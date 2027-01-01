//! Reads commands, runs at most one call, and writes events.

use std::future::Future;
use std::sync::Arc;
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWrite, BufReader};
use tokio::sync::mpsc::{UnboundedSender, unbounded_channel};
use tokio::task::JoinHandle;
use tokio::time::timeout;

use crate::call::{self, Control, End, Request, WITHDRAW_LIMIT};
use crate::engine::{Engine, HANG_UP_LIMIT, LinkCommand};
use crate::output::{self, Output};
use crate::phone::PhoneNumber;
use crate::protocol::{Command, Event, LinkState, PROTOCOL, PairMethod};

const DEFAULT_RING: Duration = Duration::from_secs(45);
const RING_RANGE: (Duration, Duration) = (Duration::from_secs(5), Duration::from_secs(120));

/// The daemon kills the program 3 seconds after closing stdin. These add up to less.
const CALL_CLOSE_LIMIT: Duration = Duration::from_millis(1900);
const ENGINE_CLOSE_LIMIT: Duration = Duration::from_millis(700);
const WRITE_CLOSE_LIMIT: Duration = Duration::from_millis(200);

// The slowest way a call closes: withdrawing it while it is still being placed.
const _: () =
    assert!(WITHDRAW_LIMIT.as_millis() + HANG_UP_LIMIT.as_millis() < CALL_CLOSE_LIMIT.as_millis());

struct ActiveCall {
    id: String,
    control: UnboundedSender<Control>,
    task: JoinHandle<()>,
}

struct App<E> {
    engine: Arc<E>,
    /// The only number this program will ring.
    allow: Option<PhoneNumber>,
    output: Output,
    call: Option<ActiveCall>,
}

/// Runs until stdin closes, `shutdown` arrives, nobody reads stdout, or `stop` resolves.
pub async fn run<E: Engine>(
    input: impl AsyncRead + Unpin,
    output: impl AsyncWrite + Unpin + Send + 'static,
    allow: Option<PhoneNumber>,
    stop: impl Future<Output = ()>,
    start_engine: impl FnOnce(Output) -> E,
) {
    let (events, writer) = output::channel();
    let mut writer = tokio::spawn(writer.run(output));
    events.send(Event::Ready {
        protocol: PROTOCOL,
        version: env!("CARGO_PKG_VERSION"),
    });
    let mut app = App {
        engine: Arc::new(start_engine(events.clone())),
        allow,
        output: events,
        call: None,
    };

    let mut lines = BufReader::new(input).lines();
    let mut stop = std::pin::pin!(stop);
    loop {
        tokio::select! {
            line = lines.next_line() => match line {
                Ok(Some(line)) => if !app.handle(&line).await { break },
                Ok(None) | Err(_) => break,
            },
            _ = &mut writer => break,
            () = &mut stop => break,
        }
    }

    app.end_call().await;
    let _ = timeout(ENGINE_CLOSE_LIMIT, app.engine.shutdown()).await;
    drop(app);
    if !writer.is_finished() {
        let _ = timeout(WRITE_CLOSE_LIMIT, writer).await;
    }
}

impl<E: Engine> App<E> {
    /// False when the program should exit.
    async fn handle(&mut self, line: &str) -> bool {
        if line.trim().is_empty() {
            return true;
        }
        let command = match serde_json::from_str(line) {
            Ok(command) => command,
            Err(error) => {
                // Only the position: the text of the error can quote the line.
                let message = format!("Not a valid command (column {}).", error.column());
                self.output.error("bad_command", message, None);
                return true;
            }
        };
        match command {
            Command::Pair { method, phone } => self.pair(method, phone.as_deref()),
            Command::CancelPair => self.engine.link(LinkCommand::CancelPair),
            Command::Unlink => {
                self.end_call().await;
                self.engine.link(LinkCommand::Unlink);
            }
            Command::Call {
                call_id,
                to,
                ring_timeout_ms,
            } => self.place_call(call_id, &to, ring_timeout_ms),
            Command::Audio { call_id, pcm } => match STANDARD.decode(pcm) {
                Ok(bytes) => self.control(&call_id, Control::Audio(bytes)),
                Err(_) => self.output.error(
                    "bad_audio",
                    "The sound is not valid base64.",
                    Some(&call_id),
                ),
            },
            Command::ClearAudio { call_id } => self.control(&call_id, Control::ClearAudio),
            Command::Hangup {
                call_id,
                after_queued,
            } => self.control(&call_id, Control::HangUp { after_queued }),
            Command::Shutdown => return false,
        }
        true
    }

    fn pair(&self, method: PairMethod, phone: Option<&str>) {
        let command = match (method, phone.and_then(PhoneNumber::parse)) {
            (PairMethod::Qr, _) => LinkCommand::PairWithQr,
            (PairMethod::Code, Some(phone)) => LinkCommand::PairWithCode(phone),
            (PairMethod::Code, None) => {
                self.output.error(
                    "bad_number",
                    "Enter the phone number with its country code, starting with +.",
                    None,
                );
                self.output.send(Event::Link(LinkState::Unlinked.into()));
                return;
            }
        };
        self.engine.link(command);
    }

    fn place_call(&mut self, call_id: String, to: &str, ring_timeout_ms: Option<u64>) {
        if let Some(active) = self.active()
            && active.id == call_id
        {
            self.output.error(
                "duplicate_call",
                "This call is already running.",
                Some(&call_id),
            );
            return;
        }
        let refusal = if self.active().is_some() {
            Some("Another call is running.")
        } else if self.allow.is_none() {
            Some("No number is allowed to be called yet.")
        } else if PhoneNumber::parse(to) != self.allow {
            Some("This number is not the one this program may call.")
        } else {
            None
        };
        let (None, Some(to)) = (refusal, self.allow.clone()) else {
            let end = End::failed(refusal.unwrap_or_default());
            self.output.send(end.into_event(call_id));
            return;
        };

        let request = Request {
            call_id: call_id.clone(),
            to,
            ring_timeout: ring_timeout_ms
                .map_or(DEFAULT_RING, Duration::from_millis)
                .clamp(RING_RANGE.0, RING_RANGE.1),
        };
        let (control, commands) = unbounded_channel();
        let output = self.output.clone();
        let running = call::run(self.engine.clone(), request, commands, output.clone());
        let id = call_id.clone();
        let task = tokio::spawn(async move {
            let end = tokio::spawn(running)
                .await
                .unwrap_or_else(|_| End::failed("The call program had an internal error."));
            output.send(end.into_event(id));
        });
        self.call = Some(ActiveCall {
            id: call_id,
            control,
            task,
        });
    }

    /// The running call. `control` closes before `ended` is sent, so a daemon that answers `ended`
    /// with the next call never finds the old one here.
    fn active(&self) -> Option<&ActiveCall> {
        self.call.as_ref().filter(|call| !call.control.is_closed())
    }

    /// Ignores a call that is over: the daemon can be a moment behind.
    fn control(&self, call_id: &str, control: Control) {
        if let Some(call) = self.active().filter(|call| call.id == call_id) {
            let _ = call.control.send(control);
        }
    }

    async fn end_call(&mut self) {
        if let Some(ActiveCall { control, task, .. }) = self.call.take() {
            drop(control);
            let _ = timeout(CALL_CLOSE_LIMIT, task).await;
        }
    }
}

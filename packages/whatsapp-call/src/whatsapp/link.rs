//! Linking the account and keeping it connected. One task owns the client, so commands and the
//! library's events are handled one at a time.

use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender};
use tokio::sync::oneshot;
use tokio::task::JoinHandle;
use tokio::time::{Instant, sleep_until, timeout};
use whatsapp_rust::bot::Bot;
use whatsapp_rust::cache_config::{CacheConfig, MsgSecretPolicy};
use whatsapp_rust::pair_code::PairCodeOptions;
use whatsapp_rust::prelude::{
    DeregistrationOutcome, Event as LibraryEvent, EventHandler, EventInterest, EventKind,
    SqliteStore, Subscription,
};
use whatsapp_rust::wacore::store::DevicePropsOverride;
use whatsapp_rust::{Client, Jid};

use super::line::CallSignal;
use super::network::{PublicRelays, WhatsAppWeb};
use super::state::StateDir;
use super::{Account, Shared, lock};
use crate::engine::LinkCommand;
use crate::output::Output;
use crate::phone::PhoneNumber;
use crate::protocol::{Event, Link, LinkState};

/// The name the user sees under "Linked devices" in WhatsApp.
const DEVICE_NAME: &str = "Paseo";

const FIRST_CODE_LIMIT: Duration = Duration::from_secs(45);
/// How long after a code runs out the phone may still be finishing with it.
const CODE_SLACK: Duration = Duration::from_secs(75);
const LOGOUT_LIMIT: Duration = Duration::from_secs(8);
const CLOSE_LIMIT: Duration = Duration::from_secs(3);
const RETRY_RANGE: (Duration, Duration) = (Duration::from_secs(60), Duration::from_secs(3600));

pub enum Message {
    Command(LinkCommand),
    /// From the library, with the session it belongs to. A closed session can still be talking.
    Seen(u64, Seen),
    Shutdown(oneshot::Sender<()>),
}

/// The library's events that matter here. Everything else, messages above all, is never looked at.
pub enum Seen {
    Qr { text: String, valid: Duration },
    Code { text: String, valid: Duration },
    CodeRefused,
    QrCodesUsedUp,
    Paired,
    PairingFailed,
    Connected,
    Disconnected,
    LoggedOut { locked: bool },
    Banned,
    Outdated,
    Replaced,
    Stopped,
}

enum Session {
    None,
    Pairing {
        running: Running,
        with_code: bool,
        give_up: Instant,
    },
    Linked(Running),
    /// The library stopped on its own. The account is still linked.
    Waiting {
        until: Instant,
    },
}

struct Running {
    id: u64,
    client: Arc<Client>,
    task: JoinHandle<()>,
    _subscription: Subscription,
}

pub struct LinkTask {
    state: StateDir,
    output: Output,
    shared: Arc<Shared>,
    messages: UnboundedSender<Message>,
    session: Session,
    last_id: u64,
    retry_after: Duration,
}

impl LinkTask {
    pub fn new(
        state: StateDir,
        output: Output,
        shared: Arc<Shared>,
        messages: UnboundedSender<Message>,
    ) -> Self {
        Self {
            state,
            output,
            shared,
            messages,
            session: Session::None,
            last_id: 0,
            retry_after: RETRY_RANGE.0,
        }
    }

    pub async fn run(mut self, mut inbox: UnboundedReceiver<Message>) {
        if self.state.has_session() {
            self.resume().await;
        } else {
            self.report(LinkState::Unlinked);
        }
        loop {
            let deadline = match &self.session {
                Session::Pairing { give_up, .. } => Some(*give_up),
                Session::Waiting { until } => Some(*until),
                Session::None | Session::Linked(_) => None,
            };
            tokio::select! {
                message = inbox.recv() => match message {
                    Some(Message::Command(command)) => self.on_command(command).await,
                    Some(Message::Seen(id, seen)) => if self.current() == Some(id) {
                        self.on_seen(seen).await;
                    },
                    Some(Message::Shutdown(done)) => {
                        self.close().await;
                        let _ = done.send(());
                        return;
                    }
                    None => return,
                },
                () = sleep_until(deadline.unwrap_or_else(Instant::now)), if deadline.is_some() => {
                    self.on_deadline().await;
                }
            }
        }
    }

    fn current(&self) -> Option<u64> {
        match &self.session {
            Session::Pairing { running, .. } | Session::Linked(running) => Some(running.id),
            Session::None | Session::Waiting { .. } => None,
        }
    }

    async fn on_command(&mut self, command: LinkCommand) {
        match command {
            LinkCommand::PairWithQr => self.pair(None).await,
            LinkCommand::PairWithCode(phone) => self.pair(Some(phone)).await,
            LinkCommand::CancelPair => {
                if matches!(self.session, Session::Pairing { .. }) {
                    self.forget(LinkState::Unlinked).await;
                }
            }
            LinkCommand::Unlink => {
                if !matches!(self.session, Session::None | Session::Pairing { .. })
                    && !self.log_out().await
                {
                    self.output.error(
                        "unlink_incomplete",
                        "WhatsApp could not be told. Remove Paseo under Linked devices on the phone.",
                        None,
                    );
                }
                self.forget(LinkState::Unlinked).await;
            }
        }
    }

    async fn pair(&mut self, phone: Option<PhoneNumber>) {
        if matches!(self.session, Session::Linked(_) | Session::Waiting { .. }) {
            self.output.error(
                "already_linked",
                "A WhatsApp account is already linked. Unlink it first.",
                None,
            );
            return;
        }
        self.close().await;
        if let Err(error) = self.state.clear() {
            return self.pairing_failed(&format!("Old linking data is in the way: {error}"));
        }
        let with_code = phone.is_some();
        match self.open(phone).await {
            Ok(running) => {
                self.session = Session::Pairing {
                    running,
                    with_code,
                    give_up: Instant::now() + FIRST_CODE_LIMIT,
                };
                self.report(LinkState::Pairing);
            }
            Err(error) => self.pairing_failed(&error),
        }
    }

    async fn on_seen(&mut self, seen: Seen) {
        if let Session::Pairing {
            with_code, give_up, ..
        } = &mut self.session
        {
            let with_code = *with_code;
            let failure = match seen {
                // Asking for a code makes WhatsApp send QR codes as well.
                Seen::Qr { .. } | Seen::QrCodesUsedUp if with_code => return,
                Seen::Qr { text, valid } | Seen::Code { text, valid } => {
                    *give_up = Instant::now() + valid + CODE_SLACK;
                    let (qr, code) = if with_code {
                        (None, Some(text))
                    } else {
                        (Some(text), None)
                    };
                    self.output.send(Event::Link(Link {
                        qr,
                        code,
                        expires_at: Some(unix_ms(valid)),
                        ..LinkState::Pairing.into()
                    }));
                    return;
                }
                Seen::Paired => {
                    if let Session::Pairing { running, .. } =
                        std::mem::replace(&mut self.session, Session::None)
                    {
                        self.linked(running);
                    }
                    return;
                }
                Seen::Connected | Seen::Disconnected => return,
                Seen::QrCodesUsedUp => "The QR code ran out before it was scanned. Try again.",
                Seen::CodeRefused => {
                    "WhatsApp did not give a code for this number. Check the number, or wait a few \
                     minutes and try again."
                }
                Seen::PairingFailed | Seen::LoggedOut { .. } => {
                    "WhatsApp did not complete the link."
                }
                Seen::Banned => "WhatsApp has suspended this account for now.",
                Seen::Outdated => "WhatsApp no longer accepts this version of the call program.",
                Seen::Replaced | Seen::Stopped => "The connection to WhatsApp ended. Try again.",
            };
            self.close().await;
            self.pairing_failed(failure);
            return;
        }

        let (code, problem) = match seen {
            Seen::Connected => {
                self.retry_after = RETRY_RANGE.0;
                let account = self.account();
                self.output.send(Event::Link(Link {
                    account,
                    ..LinkState::Connected.into()
                }));
                return;
            }
            Seen::Disconnected => return self.report(LinkState::Connecting),
            Seen::LoggedOut { locked } => {
                if locked {
                    self.output
                        .error("account_locked", "WhatsApp has locked this account.", None);
                }
                return self.forget(LinkState::LoggedOut).await;
            }
            Seen::Banned => (
                "account_suspended",
                "WhatsApp has suspended this account for now.",
            ),
            Seen::Outdated => (
                "outdated",
                "WhatsApp no longer accepts this version of the call program. Update Paseo.",
            ),
            Seen::Replaced => (
                "connection_replaced",
                "Another program connected with the same link.",
            ),
            // Also follows each of the three above, by which time the session is `Waiting`.
            Seen::Stopped => ("connection_stopped", "The connection to WhatsApp ended."),
            _ => return,
        };
        self.output.error(code, problem, None);
        self.wait_and_retry().await;
    }

    async fn on_deadline(&mut self) {
        match self.session {
            Session::Pairing { .. } => {
                self.close().await;
                self.pairing_failed("Linking took too long. Try again.");
            }
            Session::Waiting { .. } => self.resume().await,
            Session::None | Session::Linked(_) => {}
        }
    }

    async fn resume(&mut self) {
        match self.open(None).await {
            Ok(running) if running.client.pn().is_some() => self.linked(running),
            // Linking was interrupted before it finished.
            Ok(running) => {
                running.close().await;
                self.forget(LinkState::Unlinked).await;
            }
            Err(error) => {
                self.output.error("state_unreadable", error, None);
                self.wait_and_retry().await;
            }
        }
    }

    fn linked(&mut self, running: Running) {
        *lock(&self.shared.account) = Account::Linked(running.client.clone());
        self.session = Session::Linked(running);
        self.report(LinkState::Connecting);
    }

    async fn wait_and_retry(&mut self) {
        self.close().await;
        *lock(&self.shared.account) = Account::Offline;
        self.session = Session::Waiting {
            until: Instant::now() + self.retry_after,
        };
        self.retry_after = (self.retry_after * 2).min(RETRY_RANGE.1);
        self.report(LinkState::Connecting);
    }

    /// False when WhatsApp did not confirm, for example without a connection.
    async fn log_out(&mut self) -> bool {
        let Session::Linked(running) = &self.session else {
            return false;
        };
        let report = timeout(LOGOUT_LIMIT, running.client.logout()).await;
        matches!(report, Ok(report) if matches!(report.deregistration, DeregistrationOutcome::Confirmed))
    }

    async fn close(&mut self) {
        *lock(&self.shared.account) = Account::Unlinked;
        match std::mem::replace(&mut self.session, Session::None) {
            Session::Pairing { running, .. } | Session::Linked(running) => running.close().await,
            Session::None | Session::Waiting { .. } => {}
        }
    }

    async fn forget(&mut self, state: LinkState) {
        self.close().await;
        if let Err(error) = self.state.clear() {
            let message = format!("The link's keys could not be deleted: {error}");
            self.output.error("state_not_deleted", message, None);
        }
        self.report(state);
    }

    fn pairing_failed(&self, message: &str) {
        if let Err(error) = self.state.clear() {
            log::warn!("could not delete the keys of an unfinished link: {error}");
        }
        self.output.error("pairing_failed", message, None);
        self.report(LinkState::Unlinked);
    }

    fn report(&self, state: LinkState) {
        self.output.send(Event::Link(state.into()));
    }

    fn account(&self) -> Option<String> {
        let client = lock(&self.shared.account).clone().client().ok()?;
        client.pn().map(|jid| format!("+{}", jid.user))
    }

    async fn open(&mut self, phone: Option<PhoneNumber>) -> Result<Running, String> {
        let database = self.state.database();
        let path = database
            .to_str()
            .ok_or("The state directory's name is not valid text.")?;
        let store = SqliteStore::open(path)
            .await
            .map_err(|error| format!("The link's keys could not be opened: {error}"))?;

        // The library needs no message, old or new, to place a call.
        let mut cache = CacheConfig::default();
        cache.msg_secret_policy = MsgSecretPolicy::Disabled;
        cache.seed_msg_secrets_from_history = false;
        let mut builder = Bot::builder()
            .with_backend(store)
            .with_http_client(WhatsAppWeb::new())
            .with_cache_config(cache)
            .with_device_props(DevicePropsOverride::new().with_os(DEVICE_NAME))
            .skip_history_sync();
        if let Some(phone) = phone {
            builder = builder.with_pair_code(PairCodeOptions {
                phone_number: phone.digits().to_owned(),
                ..Default::default()
            });
        }
        let bot = builder
            .build()
            .await
            .map_err(|error| format!("WhatsApp could not be started: {error}"))?;

        self.last_id += 1;
        let id = self.last_id;
        let client = bot.client();
        client.set_relay_datagram_dialer(Arc::new(PublicRelays));
        let subscription = client.subscribe_handler(Arc::new(Listener {
            id,
            messages: self.messages.clone(),
            shared: self.shared.clone(),
        }));
        let messages = self.messages.clone();
        let task = tokio::spawn(async move {
            bot.run().await;
            let _ = messages.send(Message::Seen(id, Seen::Stopped));
        });
        Ok(Running {
            id,
            client,
            task,
            _subscription: subscription,
        })
    }
}

impl Running {
    async fn close(mut self) {
        let stopping = async {
            let _ = self.client.shutdown().await;
            let _ = (&mut self.task).await;
        };
        if timeout(CLOSE_LIMIT, stopping).await.is_err() {
            self.task.abort();
        }
    }
}

struct Listener {
    id: u64,
    messages: UnboundedSender<Message>,
    shared: Arc<Shared>,
}

impl EventHandler for Listener {
    fn interest(&self) -> EventInterest {
        EventInterest::of(&[
            EventKind::PairingQrCode,
            EventKind::PairingCode,
            EventKind::PairingCodeError,
            EventKind::PairingQrCodesExhausted,
            EventKind::PairSuccess,
            EventKind::PairError,
            EventKind::Connected,
            EventKind::Disconnected,
            EventKind::LoggedOut,
            EventKind::TemporaryBan,
            EventKind::ClientOutdated,
            EventKind::StreamReplaced,
            EventKind::IncomingCall,
        ])
    }

    fn handle_event(&self, event: Arc<LibraryEvent>) {
        let seen = match &*event {
            LibraryEvent::IncomingCall(call) => return self.on_call(&call.from, &call.action),
            LibraryEvent::PairingQrCode(qr) => Seen::Qr {
                text: qr.code.clone(),
                valid: qr.timeout,
            },
            LibraryEvent::PairingCode(code) => Seen::Code {
                text: code.code.clone(),
                valid: code.timeout,
            },
            LibraryEvent::PairingCodeError(_) => Seen::CodeRefused,
            LibraryEvent::PairingQrCodesExhausted(_) => Seen::QrCodesUsedUp,
            LibraryEvent::PairSuccess(_) => Seen::Paired,
            LibraryEvent::PairError(_) => Seen::PairingFailed,
            LibraryEvent::Connected(_) => Seen::Connected,
            LibraryEvent::Disconnected(_) => Seen::Disconnected,
            LibraryEvent::LoggedOut(out) => Seen::LoggedOut {
                locked: matches!(
                    out.reason,
                    whatsapp_rust::types::events::ConnectFailureReason::AccountLocked
                ),
            },
            LibraryEvent::TemporaryBan(_) => Seen::Banned,
            LibraryEvent::ClientOutdated(_) => Seen::Outdated,
            LibraryEvent::StreamReplaced(_) => Seen::Replaced,
            _ => return,
        };
        let _ = self.messages.send(Message::Seen(self.id, seen));
    }
}

impl Listener {
    /// Passes on what is said about the call being placed. Calls from other people are left alone:
    /// their offers are not even read, and their other signals match no call of ours.
    fn on_call(&self, from: &Jid, action: &whatsapp_rust::wacore::types::call::CallAction) {
        if let Some(signal) = CallSignal::read(from, action)
            && let Some(calls) = &*lock(&self.shared.call_signals)
        {
            let _ = calls.send(signal);
        }
    }
}

fn unix_ms(from_now: Duration) -> u64 {
    let now = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default();
    (now + from_now).as_millis() as u64
}

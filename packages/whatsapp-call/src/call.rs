//! One call from dialling to its single `ended` event.

use std::pin::pin;
use std::sync::Arc;
use std::time::Duration;

use tokio::sync::mpsc::UnboundedReceiver;
use tokio::time::{Instant, Interval, interval, sleep_until, timeout_at};
use whatsapp_rust::async_channel::{Receiver, Sender, bounded};

use crate::engine::{AudioPorts, Engine, Line, LineEnd, LineEvent};
use crate::output::Output;
use crate::phone::PhoneNumber;
use crate::playout::{FRAME, Playout};
use crate::protocol::{CallState, EndReason, Event};

/// Frames handed to the encoder ahead of time. Few, because `clear_audio` cannot take them back.
const MIC_FRAMES: usize = 2;
const SPEAKER_FRAMES: usize = 64;

/// Hanging up while the call is being placed waits this long for the offer, to be able to withdraw
/// it. Otherwise the phone would keep ringing.
pub const WITHDRAW_LIMIT: Duration = Duration::from_millis(800);

/// Sound that has left the queue still has to be encoded, travel and be played.
const GOODBYE_TAIL: Duration = Duration::from_millis(600);
/// How much longer than its own length the last queued sound may take.
const GOODBYE_SLACK: Duration = Duration::from_secs(5);

/// WhatsApp's own app gives up on a call without sound after about 30 seconds.
const NO_SOUND_LIMIT: Duration = Duration::from_secs(25);
/// Long enough for a phone that changes networks. A muted phone still sends packets.
const LOST_LIMIT: Duration = Duration::from_secs(45);

const NO_SOUND: &str = "The call was answered, but no sound arrived from the phone.";
const LOST: &str = "The connection to the phone was lost.";

pub struct Request {
    pub call_id: String,
    pub to: PhoneNumber,
    pub ring_timeout: Duration,
}

pub enum Control {
    Audio(Vec<u8>),
    ClearAudio,
    HangUp { after_queued: bool },
}

#[derive(Debug, PartialEq)]
pub struct End {
    reason: EndReason,
    detail: Option<String>,
}

impl End {
    const LOCAL: Self = Self {
        reason: EndReason::HangupLocal,
        detail: None,
    };

    pub fn failed(detail: impl Into<String>) -> Self {
        Self {
            reason: EndReason::Failed,
            detail: Some(detail.into()),
        }
    }

    pub fn into_event(self, call_id: String) -> Event {
        Event::Call {
            call_id,
            state: CallState::Ended,
            reason: Some(self.reason),
            detail: self.detail,
        }
    }
}

impl From<LineEnd> for End {
    fn from(end: LineEnd) -> Self {
        let reason = match end {
            LineEnd::Declined => EndReason::Declined,
            LineEnd::Busy => EndReason::Busy,
            LineEnd::NoAnswer => EndReason::NoAnswer,
            LineEnd::HungUp => EndReason::HangupRemote,
            LineEnd::Failed(detail) => return Self::failed(detail),
        };
        Self {
            reason,
            detail: None,
        }
    }
}

/// Runs the call and says how it ended. The caller reports the end, so that it is reported once
/// even if this panics. A closed `control` hangs up.
pub async fn run<E: Engine>(
    engine: Arc<E>,
    request: Request,
    mut control: UnboundedReceiver<Control>,
    output: Output,
) -> End {
    output.call(&request.call_id, CallState::Dialing);
    let (mic, mic_frames) = bounded(MIC_FRAMES);
    let (speaker_frames, speaker) = bounded(SPEAKER_FRAMES);
    let ports = AudioPorts {
        mic: mic_frames,
        speaker: speaker_frames,
    };
    let mut playout = Playout::default();

    let mut dial = pin!(engine.dial(request.to, ports));
    let line = loop {
        tokio::select! {
            result = &mut dial => match result {
                Ok(line) => break line,
                Err(detail) => return End::failed(detail),
            },
            command = control.recv() => match command {
                Some(Control::Audio(bytes)) => {
                    playout.push(&bytes);
                }
                Some(Control::ClearAudio) => playout.clear(),
                Some(Control::HangUp { .. }) | None => {
                    let limit = Instant::now() + WITHDRAW_LIMIT;
                    if let Ok(Ok(line)) = timeout_at(limit, &mut dial).await {
                        line.hang_up().await;
                    }
                    return End::LOCAL;
                }
            },
        }
    };

    let now = Instant::now();
    Conversation {
        call_id: request.call_id,
        line,
        control,
        output,
        mic,
        speaker,
        playout,
        clock: interval(FRAME),
        stage: Stage::Ringing {
            announced: false,
            until: now + request.ring_timeout,
        },
        goodbye: None,
    }
    .run()
    .await
}

struct Conversation<L> {
    call_id: String,
    line: L,
    control: UnboundedReceiver<Control>,
    output: Output,
    mic: Sender<Vec<i16>>,
    speaker: Receiver<Vec<i16>>,
    playout: Playout,
    clock: Interval,
    stage: Stage,
    goodbye: Option<Goodbye>,
}

#[derive(Clone, Copy)]
enum Stage {
    Ringing { announced: bool, until: Instant },
    Talking(Talk),
}

#[derive(Clone, Copy)]
struct Talk {
    answered: Instant,
    /// Sound can flow. Until then speech stays queued, so that its start is not lost.
    media: bool,
    packets: u64,
    last_packet: Instant,
}

/// The daemon asked to hang up once the queued sound has been heard.
struct Goodbye {
    latest: Instant,
    played: Option<Instant>,
}

impl<L: Line> Conversation<L> {
    async fn run(mut self) -> End {
        loop {
            let talking = matches!(self.stage, Stage::Talking(_));
            let end = tokio::select! {
                event = self.line.next() => self.on_line(event).await,
                command = self.control.recv() => self.on_control(command).await,
                _ = self.clock.tick(), if talking => self.on_tick().await,
                Ok(samples) = self.speaker.recv(), if talking => {
                    self.output.audio(&self.call_id, &samples);
                    None
                }
                () = ring_limit(self.stage) => {
                    self.line.hang_up().await;
                    Some(LineEnd::NoAnswer.into())
                }
            };
            if let Some(end) = end {
                return end;
            }
        }
    }

    async fn on_line(&mut self, event: LineEvent) -> Option<End> {
        match event {
            LineEvent::Ringing => self.ringing(),
            LineEvent::Answered => self.answered(false),
            LineEvent::MediaReady => self.answered(true),
            LineEvent::Ended(end) => {
                if matches!(end, LineEnd::Failed(_)) {
                    self.line.hang_up().await;
                }
                let gave_up = matches!(end, LineEnd::HungUp) && self.never_heard();
                return Some(if gave_up {
                    End::failed(NO_SOUND)
                } else {
                    end.into()
                });
            }
        }
        None
    }

    fn ringing(&mut self) {
        if let Stage::Ringing { announced, .. } = &mut self.stage
            && !std::mem::replace(announced, true)
        {
            self.output.call(&self.call_id, CallState::Ringing);
        }
    }

    fn answered(&mut self, media: bool) {
        self.ringing();
        let now = Instant::now();
        if let Stage::Ringing { .. } = self.stage {
            self.output.call(&self.call_id, CallState::Answered);
            self.stage = Stage::Talking(Talk {
                answered: now,
                media: false,
                packets: 0,
                last_packet: now,
            });
            self.clock.reset();
        }
        if let Stage::Talking(talk) = &mut self.stage {
            talk.media |= media;
        }
    }

    /// True when the phone hung up after waiting for sound that never came.
    fn never_heard(&self) -> bool {
        match self.stage {
            Stage::Talking(talk) => {
                self.line.packets_received() == 0
                    && talk.answered.elapsed() >= Duration::from_secs(10)
            }
            Stage::Ringing { .. } => false,
        }
    }

    async fn on_control(&mut self, command: Option<Control>) -> Option<End> {
        match command {
            // Sound that comes after the goodbye is not part of it.
            Some(Control::Audio(_)) if self.goodbye.is_some() => None,
            Some(Control::Audio(bytes)) => {
                if !self.playout.push(&bytes) {
                    self.output.error(
                        "audio_queue_full",
                        "Too much sound is queued for this call. The newest part was dropped.",
                        Some(&self.call_id),
                    );
                }
                None
            }
            Some(Control::ClearAudio) => {
                self.playout.clear();
                None
            }
            Some(Control::HangUp { after_queued: true })
                if matches!(self.stage, Stage::Talking(_)) =>
            {
                let latest = Instant::now() + self.playout.queued() + GOODBYE_SLACK;
                self.goodbye.get_or_insert(Goodbye {
                    latest,
                    played: None,
                });
                None
            }
            Some(Control::HangUp { .. }) | None => {
                self.line.hang_up().await;
                Some(End::LOCAL)
            }
        }
    }

    /// Every 60 ms of a conversation: send one frame, then see whether the call should end.
    async fn on_tick(&mut self) -> Option<End> {
        let Stage::Talking(talk) = &mut self.stage else {
            return None;
        };
        let now = Instant::now();
        if talk.media && !self.mic.is_full() {
            let _ = self.mic.try_send(self.playout.next_frame());
        }

        let packets = self.line.packets_received();
        if packets != talk.packets {
            talk.packets = packets;
            talk.last_packet = now;
        }
        let silent_for = now - talk.last_packet;
        let problem = match packets {
            0 if silent_for >= NO_SOUND_LIMIT => Some(NO_SOUND),
            1.. if silent_for >= LOST_LIMIT => Some(LOST),
            _ => None,
        };
        if let Some(problem) = problem {
            self.line.hang_up().await;
            return Some(End::failed(problem));
        }

        if let Some(goodbye) = &mut self.goodbye {
            if self.playout.is_empty() {
                goodbye.played.get_or_insert(now);
            }
            let heard = goodbye.played.is_some_and(|at| now - at >= GOODBYE_TAIL);
            if heard || now >= goodbye.latest {
                self.line.hang_up().await;
                return Some(End::LOCAL);
            }
        }
        None
    }
}

async fn ring_limit(stage: Stage) {
    match stage {
        Stage::Ringing { until, .. } => sleep_until(until).await,
        Stage::Talking(_) => std::future::pending().await,
    }
}

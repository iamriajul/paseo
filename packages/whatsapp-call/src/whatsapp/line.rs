use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;

use tokio::sync::mpsc::UnboundedReceiver;
use tokio::time::{Instant, sleep_until, timeout};
use whatsapp_rust::Jid;
use whatsapp_rust::voip::{CallEvent, CallEvents, CallHandle};
use whatsapp_rust::wacore::types::call::CallAction;

use crate::engine::{HANG_UP_LIMIT, Line, LineEnd, LineEvent};

/// The library closes a call before it passes on the message that says why.
const REASON_LIMIT: Duration = Duration::from_secs(1);

/// Something one of the callee's devices, or the server, said about a call.
#[derive(Debug, PartialEq)]
pub struct CallSignal {
    call_id: String,
    kind: SignalKind,
}

#[derive(Debug, PartialEq)]
enum SignalKind {
    Ringing,
    Accepted,
    Declined,
    /// The phone itself is in another call. Linked computers say this too, for themselves only.
    PhoneBusy,
    Ended {
        reason: Option<String>,
    },
}

impl CallSignal {
    pub fn read(from: &Jid, action: &CallAction) -> Option<Self> {
        let is_phone = from.device == 0;
        let kind = match action {
            CallAction::PreAccept { .. } => SignalKind::Ringing,
            CallAction::Accept { .. } => SignalKind::Accepted,
            CallAction::Reject { reason, .. } => match reason.as_deref() {
                Some("busy") if is_phone => SignalKind::PhoneBusy,
                // One device that cannot take the call. The others keep ringing.
                Some("busy" | "enc") => return None,
                _ => SignalKind::Declined,
            },
            CallAction::Terminate { reason, .. } => SignalKind::Ended {
                reason: reason.clone(),
            },
            _ => return None,
        };
        Some(Self {
            call_id: action.call_id().to_owned(),
            kind,
        })
    }
}

fn event_for(kind: SignalKind, answered: bool) -> LineEvent {
    let end = match kind {
        SignalKind::Ringing => return LineEvent::Ringing,
        SignalKind::Accepted => return LineEvent::Answered,
        SignalKind::Declined => LineEnd::Declined,
        SignalKind::PhoneBusy => LineEnd::Busy,
        SignalKind::Ended { .. } if answered => LineEnd::HungUp,
        SignalKind::Ended { reason } => match reason.as_deref() {
            Some("timeout") => LineEnd::NoAnswer,
            Some("busy") => LineEnd::Busy,
            Some("rejected_elsewhere") => LineEnd::Declined,
            _ => LineEnd::Failed("WhatsApp ended the call before it was answered.".into()),
        },
    };
    LineEvent::Ended(end)
}

pub struct WhatsAppLine {
    handle: CallHandle,
    signals: UnboundedReceiver<CallSignal>,
    events: Option<CallEvents>,
    answered: bool,
    control_packets: AtomicU64,
    /// Why the sound could not be set up, if the library said so.
    problem: Option<String>,
    /// Set once the library has closed the call: how long to wait for the reason.
    closed: Option<Instant>,
}

impl WhatsAppLine {
    pub fn new(handle: CallHandle, signals: UnboundedReceiver<CallSignal>) -> Self {
        Self {
            events: handle.take_events(),
            handle,
            signals,
            answered: false,
            control_packets: AtomicU64::new(0),
            problem: None,
            closed: None,
        }
    }

    fn on_call_event(&mut self, event: CallEvent) -> Option<LineEvent> {
        match event {
            CallEvent::MediaConnected => {
                self.answered = true;
                return Some(LineEvent::MediaReady);
            }
            CallEvent::RtcpReceived { .. } => {
                self.control_packets.fetch_add(1, Ordering::Relaxed);
            }
            CallEvent::MediaSetupFailed(reason) => {
                log::warn!("call sound could not be set up: {reason}");
                self.problem = Some("The sound connection could not be set up.".into());
            }
            CallEvent::RelayAllocateFailed(code) => {
                self.problem = Some(format!("WhatsApp refused the sound connection ({code})."));
            }
            CallEvent::RelayAllocateTimedOut | CallEvent::RelayReconnectTimedOut => {
                self.problem = Some("WhatsApp's sound server did not answer.".into());
            }
            CallEvent::AudioSilent {
                dominant_reason, ..
            } => log::warn!("sound arrives but cannot be played: {dominant_reason:?}"),
            CallEvent::AudioCodecSwitched { from, to, .. } => {
                log::info!("the phone changed the sound format from {from:?} to {to:?}");
            }
            _ => {}
        }
        None
    }
}

impl Line for WhatsAppLine {
    async fn next(&mut self) -> LineEvent {
        loop {
            tokio::select! {
                biased;
                Some(signal) = self.signals.recv() => {
                    if signal.call_id == self.handle.call_id() {
                        let event = event_for(signal.kind, self.answered);
                        self.answered |= event == LineEvent::Answered;
                        return event;
                    }
                }
                event = next_event(&mut self.events) => match event {
                    Some(event) => if let Some(event) = self.on_call_event(event) {
                        return event;
                    },
                    None => self.events = None,
                },
                () = self.handle.wait_ended(), if self.closed.is_none() => {
                    self.closed = Some(Instant::now() + REASON_LIMIT);
                }
                () = sleep_until(self.closed.unwrap_or_else(Instant::now)), if self.closed.is_some() => {
                    let problem = self.problem.take();
                    return LineEvent::Ended(LineEnd::Failed(problem.unwrap_or_else(|| {
                        "The connection to WhatsApp was lost.".into()
                    })));
                }
            }
        }
    }

    fn packets_received(&self) -> u64 {
        u64::from(self.handle.media_stats().rtp_received)
            + self.control_packets.load(Ordering::Relaxed)
    }

    async fn hang_up(&self) {
        if timeout(HANG_UP_LIMIT, self.handle.terminate())
            .await
            .is_err()
        {
            log::warn!("could not tell the phone in time that the call is over");
        }
    }
}

/// The next media event, or `None` once there will be no more.
async fn next_event(events: &mut Option<CallEvents>) -> Option<CallEvent> {
    match events {
        Some(events) => events.recv().await.ok(),
        None => std::future::pending().await,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const CALL: &str = "CALL1";

    fn creator() -> Jid {
        Jid::lid("100000000000001")
    }

    fn device(number: u16) -> Jid {
        let mut jid = Jid::lid("100000000000002");
        jid.device = number;
        jid
    }

    fn reject(reason: Option<&str>) -> CallAction {
        CallAction::Reject {
            call_id: CALL.into(),
            call_creator: creator(),
            reason: reason.map(Into::into),
        }
    }

    fn terminate(reason: Option<&str>) -> CallAction {
        CallAction::Terminate {
            call_id: CALL.into(),
            call_creator: creator(),
            reason: reason.map(Into::into),
            duration: None,
            audio_duration: None,
        }
    }

    fn event(from: u16, action: &CallAction, answered: bool) -> Option<LineEvent> {
        let signal = CallSignal::read(&device(from), action)?;
        assert_eq!(signal.call_id, CALL);
        Some(event_for(signal.kind, answered))
    }

    #[test]
    fn ringing_and_answering() {
        let ringing = CallAction::PreAccept {
            call_id: CALL.into(),
            call_creator: creator(),
            audio: vec![],
        };
        let accepted = CallAction::Accept {
            call_id: CALL.into(),
            call_creator: creator(),
            audio: vec![],
        };
        assert_eq!(event(0, &ringing, false), Some(LineEvent::Ringing));
        assert_eq!(event(3, &accepted, false), Some(LineEvent::Answered));
    }

    #[test]
    fn a_decline_ends_the_call_but_a_busy_computer_does_not() {
        let ended = |end| Some(LineEvent::Ended(end));
        assert_eq!(event(0, &reject(None), false), ended(LineEnd::Declined));
        assert_eq!(event(5, &reject(None), false), ended(LineEnd::Declined));
        assert_eq!(event(0, &reject(Some("busy")), false), ended(LineEnd::Busy));
        assert_eq!(event(5, &reject(Some("busy")), false), None);
        assert_eq!(event(0, &reject(Some("enc")), false), None);
    }

    #[test]
    fn the_same_ending_means_something_else_before_and_after_the_answer() {
        let ended = |end| Some(LineEvent::Ended(end));
        assert_eq!(event(0, &terminate(None), true), ended(LineEnd::HungUp));
        assert_eq!(
            event(0, &terminate(Some("timeout")), false),
            ended(LineEnd::NoAnswer)
        );
        assert!(matches!(
            event(0, &terminate(None), false),
            Some(LineEvent::Ended(LineEnd::Failed(_)))
        ));
    }
}

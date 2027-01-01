//! Protocol version 1: one JSON object per line in each direction.

use serde::{Deserialize, Serialize};

pub const PROTOCOL: u32 = 1;

#[derive(Debug, PartialEq, Deserialize)]
#[serde(
    tag = "type",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum Command {
    Pair {
        method: PairMethod,
        phone: Option<String>,
    },
    CancelPair,
    Call {
        call_id: String,
        to: String,
        ring_timeout_ms: Option<u64>,
    },
    Audio {
        call_id: String,
        pcm: String,
    },
    ClearAudio {
        call_id: String,
    },
    Hangup {
        call_id: String,
        #[serde(default)]
        after_queued: bool,
    },
    Unlink,
    Shutdown,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PairMethod {
    Qr,
    Code,
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(
    tag = "type",
    rename_all = "snake_case",
    rename_all_fields = "camelCase"
)]
pub enum Event {
    Ready {
        protocol: u32,
        version: &'static str,
    },
    Link(Link),
    Call {
        call_id: String,
        state: CallState,
        #[serde(skip_serializing_if = "Option::is_none")]
        reason: Option<EndReason>,
        #[serde(skip_serializing_if = "Option::is_none")]
        detail: Option<String>,
    },
    Audio {
        call_id: String,
        pcm: String,
    },
    Error {
        code: &'static str,
        message: String,
        #[serde(skip_serializing_if = "Option::is_none")]
        call_id: Option<String>,
    },
}

#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Link {
    pub state: LinkState,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub qr: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub code: Option<String>,
    /// Unix time in milliseconds.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub account: Option<String>,
}

impl From<LinkState> for Link {
    fn from(state: LinkState) -> Self {
        Self {
            state,
            qr: None,
            code: None,
            expires_at: None,
            account: None,
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum LinkState {
    Unlinked,
    Pairing,
    Connecting,
    Connected,
    LoggedOut,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CallState {
    Dialing,
    Ringing,
    Answered,
    Ended,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum EndReason {
    HangupLocal,
    HangupRemote,
    Declined,
    Busy,
    NoAnswer,
    Failed,
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn parse(value: serde_json::Value) -> Result<Command, serde_json::Error> {
        serde_json::from_str(&value.to_string())
    }

    #[test]
    fn reads_every_command() {
        let id = || "c1".to_string();
        for (line, command) in [
            (
                json!({"type": "pair", "method": "qr"}),
                Command::Pair {
                    method: PairMethod::Qr,
                    phone: None,
                },
            ),
            (
                json!({"type": "pair", "method": "code", "phone": "+15550100123"}),
                Command::Pair {
                    method: PairMethod::Code,
                    phone: Some("+15550100123".into()),
                },
            ),
            (json!({"type": "cancel_pair"}), Command::CancelPair),
            (
                json!({"type": "call", "callId": "c1", "to": "+15550100123", "ringTimeoutMs": 45000}),
                Command::Call {
                    call_id: id(),
                    to: "+15550100123".into(),
                    ring_timeout_ms: Some(45_000),
                },
            ),
            (
                json!({"type": "audio", "callId": "c1", "pcm": "AAA="}),
                Command::Audio {
                    call_id: id(),
                    pcm: "AAA=".into(),
                },
            ),
            (
                json!({"type": "clear_audio", "callId": "c1"}),
                Command::ClearAudio { call_id: id() },
            ),
            (
                json!({"type": "hangup", "callId": "c1", "afterQueued": true}),
                Command::Hangup {
                    call_id: id(),
                    after_queued: true,
                },
            ),
            (
                json!({"type": "hangup", "callId": "c1"}),
                Command::Hangup {
                    call_id: id(),
                    after_queued: false,
                },
            ),
            (json!({"type": "unlink"}), Command::Unlink),
            (json!({"type": "shutdown"}), Command::Shutdown),
        ] {
            assert_eq!(parse(line).unwrap(), command);
        }
    }

    #[test]
    fn refuses_unknown_and_incomplete_commands() {
        assert!(parse(json!({"type": "send_message", "text": "hi"})).is_err());
        assert!(parse(json!({"type": "call", "to": "+15550100123"})).is_err());
        assert!(parse(json!({"type": "pair", "method": "sms"})).is_err());
    }

    #[test]
    fn writes_events_as_the_daemon_reads_them() {
        let text = |event: &Event| serde_json::to_value(event).unwrap();
        assert_eq!(
            text(&Event::Link(Link {
                expires_at: Some(5),
                qr: Some("2@a".into()),
                ..LinkState::Pairing.into()
            })),
            json!({"type": "link", "state": "pairing", "qr": "2@a", "expiresAt": 5})
        );
        assert_eq!(
            text(&Event::Link(LinkState::LoggedOut.into())),
            json!({"type": "link", "state": "logged_out"})
        );
        assert_eq!(
            text(&Event::Call {
                call_id: "c1".into(),
                state: CallState::Ended,
                reason: Some(EndReason::HangupRemote),
                detail: None,
            }),
            json!({"type": "call", "callId": "c1", "state": "ended", "reason": "hangup_remote"})
        );
        assert_eq!(
            text(&Event::Error {
                code: "bad_command",
                message: "no".into(),
                call_id: Some("c1".into()),
            }),
            json!({"type": "error", "code": "bad_command", "message": "no", "callId": "c1"})
        );
    }
}

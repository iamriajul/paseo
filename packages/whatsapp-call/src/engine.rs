//! What the program needs from a phone network. WhatsApp is the real one; tests use a fake.

use std::future::Future;

use whatsapp_rust::async_channel::{Receiver, Sender};

use crate::phone::PhoneNumber;

pub trait Engine: Send + Sync + 'static {
    type Line: Line;

    /// Queues a change to the account link. The engine reports the result as link events.
    fn link(&self, command: LinkCommand);

    /// Looks the number up and starts ringing it. An error says why in words for the user.
    fn dial(
        &self,
        to: PhoneNumber,
        audio: AudioPorts,
    ) -> impl Future<Output = Result<Self::Line, String>> + Send;

    fn shutdown(&self) -> impl Future<Output = ()> + Send;
}

#[derive(Clone, Debug, PartialEq)]
pub enum LinkCommand {
    PairWithQr,
    PairWithCode(PhoneNumber),
    CancelPair,
    Unlink,
}

/// Mono 16 kHz samples. `mic` carries frames of exactly `playout::FRAME_SAMPLES`.
pub struct AudioPorts {
    pub mic: Receiver<Vec<i16>>,
    pub speaker: Sender<Vec<i16>>,
}

/// One call that has been placed.
pub trait Line: Send + Sync + 'static {
    /// The next thing that happened. Dropping the future loses nothing.
    fn next(&mut self) -> impl Future<Output = LineEvent> + Send;

    /// How many media packets the other side has sent so far.
    fn packets_received(&self) -> u64;

    /// Tells the other side and closes the call. Returns within `HANG_UP_LIMIT`.
    fn hang_up(&self) -> impl Future<Output = ()> + Send;
}

pub const HANG_UP_LIMIT: std::time::Duration = std::time::Duration::from_millis(1000);

#[derive(Clone, Debug, PartialEq)]
pub enum LineEvent {
    Ringing,
    Answered,
    /// Sound can flow. Implies `Answered`.
    MediaReady,
    Ended(LineEnd),
}

#[derive(Clone, Debug, PartialEq)]
pub enum LineEnd {
    Declined,
    Busy,
    NoAnswer,
    HungUp,
    Failed(String),
}

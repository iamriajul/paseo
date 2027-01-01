use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use tokio::io::{AsyncWrite, AsyncWriteExt};
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};

use crate::protocol::{CallState, Event};

/// Sound the daemon has not read yet, in events. Past this it is not listening, and sound is
/// dropped so that memory stays bounded. Every other event is always kept.
const MAX_WAITING_AUDIO: usize = 250;

/// Where events go. One task writes them, in order.
#[derive(Clone)]
pub struct Output {
    events: UnboundedSender<Event>,
    waiting_audio: Arc<AtomicUsize>,
}

pub struct Writer {
    events: UnboundedReceiver<Event>,
    waiting_audio: Arc<AtomicUsize>,
}

pub fn channel() -> (Output, Writer) {
    let (sender, receiver) = unbounded_channel();
    let waiting_audio = Arc::new(AtomicUsize::new(0));
    (
        Output {
            events: sender,
            waiting_audio: waiting_audio.clone(),
        },
        Writer {
            events: receiver,
            waiting_audio,
        },
    )
}

impl Output {
    pub fn send(&self, event: Event) {
        let _ = self.events.send(event);
    }

    pub fn call(&self, call_id: &str, state: CallState) {
        self.send(Event::Call {
            call_id: call_id.into(),
            state,
            reason: None,
            detail: None,
        });
    }

    pub fn audio(&self, call_id: &str, samples: &[i16]) {
        if self.waiting_audio.load(Ordering::Relaxed) >= MAX_WAITING_AUDIO {
            return;
        }
        self.waiting_audio.fetch_add(1, Ordering::Relaxed);
        let bytes: Vec<u8> = samples.iter().flat_map(|s| s.to_le_bytes()).collect();
        self.send(Event::Audio {
            call_id: call_id.into(),
            pcm: STANDARD.encode(bytes),
        });
    }

    pub fn error(&self, code: &'static str, message: impl Into<String>, call_id: Option<&str>) {
        self.send(Event::Error {
            code,
            message: message.into(),
            call_id: call_id.map(Into::into),
        });
    }
}

impl Writer {
    /// Writes until every `Output` is gone or nobody reads any more.
    pub async fn run(mut self, mut writer: impl AsyncWrite + Unpin) -> std::io::Result<()> {
        while let Some(event) = self.events.recv().await {
            if matches!(event, Event::Audio { .. }) {
                self.waiting_audio.fetch_sub(1, Ordering::Relaxed);
            }
            let mut line = serde_json::to_vec(&event)?;
            line.push(b'\n');
            writer.write_all(&line).await?;
            writer.flush().await?;
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn drops_sound_nobody_reads_but_never_a_call_event() {
        let (output, mut writer) = channel();
        for _ in 0..MAX_WAITING_AUDIO * 2 {
            output.audio("c1", &[0; 320]);
        }
        output.call("c1", CallState::Ended);
        drop(output);
        let mut audio = 0;
        let mut ended = 0;
        while let Some(event) = writer.events.recv().await {
            match event {
                Event::Audio { .. } => audio += 1,
                _ => ended += 1,
            }
        }
        assert_eq!((audio, ended), (MAX_WAITING_AUDIO, 1));
    }
}

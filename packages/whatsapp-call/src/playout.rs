use std::collections::VecDeque;
use std::time::Duration;

pub const SAMPLE_RATE: usize = 16_000;
/// WhatsApp takes exactly 60 ms of sound per frame.
pub const FRAME_SAMPLES: usize = 960;
pub const FRAME: Duration = Duration::from_millis(60);

/// Ten minutes. A voice model produces speech faster than it is spoken, so the queue runs long.
const MAX_SAMPLES: usize = SAMPLE_RATE * 600;

/// Sound waiting to be spoken into the call. It arrives in chunks of any length and leaves one
/// frame at a time.
#[derive(Default)]
pub struct Playout {
    samples: VecDeque<i16>,
    /// The first byte of a sample whose second byte is in the next chunk.
    half: Option<u8>,
}

impl Playout {
    /// Queues little-endian 16-bit samples. False when the queue is full and the chunk was dropped.
    pub fn push(&mut self, bytes: &[u8]) -> bool {
        if self.samples.len() + bytes.len() / 2 > MAX_SAMPLES {
            return false;
        }
        for &byte in bytes {
            match self.half.take() {
                Some(low) => self.samples.push_back(i16::from_le_bytes([low, byte])),
                None => self.half = Some(byte),
            }
        }
        true
    }

    pub fn clear(&mut self) {
        self.samples.clear();
        self.half = None;
    }

    pub fn is_empty(&self) -> bool {
        self.samples.is_empty()
    }

    pub fn queued(&self) -> Duration {
        Duration::from_millis((self.samples.len() * 1000 / SAMPLE_RATE) as u64)
    }

    /// The next 60 ms, filled up with silence, so the other side always gets a steady stream.
    pub fn next_frame(&mut self) -> Vec<i16> {
        let available = self.samples.len().min(FRAME_SAMPLES);
        let mut frame: Vec<i16> = self.samples.drain(..available).collect();
        frame.resize(FRAME_SAMPLES, 0);
        frame
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bytes(samples: &[i16]) -> Vec<u8> {
        samples.iter().flat_map(|s| s.to_le_bytes()).collect()
    }

    #[test]
    fn chunks_of_any_length_come_out_as_whole_frames_in_order() {
        let samples: Vec<i16> = (0..2000).collect();
        let mut playout = Playout::default();
        for chunk in bytes(&samples).chunks(333) {
            assert!(playout.push(chunk));
        }
        assert_eq!(playout.queued(), Duration::from_millis(125));
        let mut out = Vec::new();
        for _ in 0..3 {
            let frame = playout.next_frame();
            assert_eq!(frame.len(), FRAME_SAMPLES);
            out.extend(frame);
        }
        assert_eq!(out[..2000], samples[..]);
        assert!(out[2000..].iter().all(|&s| s == 0));
        assert!(playout.is_empty());
    }

    #[test]
    fn clear_drops_everything_including_half_a_sample() {
        let mut playout = Playout::default();
        playout.push(&[1, 2, 3]);
        playout.clear();
        assert!(playout.is_empty());
        playout.push(&bytes(&[7]));
        assert_eq!(playout.next_frame()[0], 7);
    }

    #[test]
    fn a_full_queue_refuses_more() {
        let mut playout = Playout::default();
        assert!(playout.push(&vec![0; MAX_SAMPLES * 2]));
        assert!(!playout.push(&[0, 0]));
        playout.next_frame();
        assert!(playout.push(&[0, 0]));
    }
}

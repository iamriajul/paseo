//! The whole program, from a JSON line in to a JSON line out, on a fake phone network. Time is
//! simulated, so the waits cost nothing and the pacing is exact.

use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use base64::Engine as _;
use base64::engine::general_purpose::STANDARD;
use paseo_whatsapp_call::app;
use paseo_whatsapp_call::engine::{AudioPorts, Engine, Line, LineEnd, LineEvent, LinkCommand};
use paseo_whatsapp_call::output::Output;
use paseo_whatsapp_call::phone::PhoneNumber;
use paseo_whatsapp_call::protocol::{Event, LinkState};
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader, DuplexStream, Lines, duplex};
use tokio::sync::mpsc::{UnboundedReceiver, UnboundedSender, unbounded_channel};
use tokio::task::JoinHandle;
use tokio::time::{Instant, sleep, timeout};
use whatsapp_rust::voip::audio::{WaOpusDecoder, WaOpusEncoder};

const OWNER: &str = "+15550100123";

/// What the test sees and steers of the fake network.
#[derive(Default)]
struct Network {
    dialed: Mutex<Vec<String>>,
    links: Mutex<Vec<LinkCommand>>,
    /// Steers the line of the newest call.
    line: Mutex<Option<UnboundedSender<LineEvent>>>,
    dial_takes: Mutex<Duration>,
    dial_fails: Mutex<Option<String>>,
    hang_up_takes: Mutex<Duration>,
    packets: Arc<AtomicU64>,
    hung_up: Arc<AtomicUsize>,
    shut_down: AtomicUsize,
}

impl Network {
    fn say(&self, event: LineEvent) {
        let line = self.line.lock().unwrap();
        line.as_ref().expect("a call").send(event).expect("a line");
    }

    fn hang_ups(&self) -> usize {
        self.hung_up.load(Ordering::SeqCst)
    }
}

struct FakeEngine {
    network: Arc<Network>,
    output: Output,
}

struct FakeLine {
    events: UnboundedReceiver<LineEvent>,
    packets: Arc<AtomicU64>,
    hung_up: Arc<AtomicUsize>,
    hang_up_takes: Duration,
}

impl Engine for FakeEngine {
    type Line = FakeLine;

    fn link(&self, command: LinkCommand) {
        self.network.links.lock().unwrap().push(command);
        self.output.send(Event::Link(LinkState::Pairing.into()));
    }

    async fn dial(&self, to: PhoneNumber, audio: AudioPorts) -> Result<FakeLine, String> {
        self.network.dialed.lock().unwrap().push(to.digits().into());
        let takes = *self.network.dial_takes.lock().unwrap();
        sleep(takes).await;
        if let Some(problem) = self.network.dial_fails.lock().unwrap().clone() {
            return Err(problem);
        }
        let (sender, events) = unbounded_channel();
        *self.network.line.lock().unwrap() = Some(sender);
        tokio::spawn(echo(audio, self.network.packets.clone()));
        Ok(FakeLine {
            events,
            packets: self.network.packets.clone(),
            hung_up: self.network.hung_up.clone(),
            hang_up_takes: *self.network.hang_up_takes.lock().unwrap(),
        })
    }

    async fn shutdown(&self) {
        self.network.shut_down.fetch_add(1, Ordering::SeqCst);
    }
}

/// A phone that plays back what it hears, through the real Opus encoder and decoder.
async fn echo(audio: AudioPorts, packets: Arc<AtomicU64>) {
    let mut encoder = WaOpusEncoder::new().unwrap();
    let mut decoder = WaOpusDecoder::new().unwrap();
    while let Ok(frame) = audio.mic.recv().await {
        let packet = encoder.encode(&frame).expect("a frame of 60 ms");
        packets.fetch_add(1, Ordering::SeqCst);
        let heard = decoder.decode(&packet).unwrap().to_vec();
        // The library hands sound over 20 ms at a time.
        for part in heard.chunks(320) {
            if audio.speaker.send(part.to_vec()).await.is_err() {
                return;
            }
        }
    }
}

impl Line for FakeLine {
    async fn next(&mut self) -> LineEvent {
        match self.events.recv().await {
            Some(event) => event,
            None => std::future::pending().await,
        }
    }

    fn packets_received(&self) -> u64 {
        self.packets.load(Ordering::SeqCst)
    }

    async fn hang_up(&self) {
        sleep(self.hang_up_takes).await;
        self.hung_up.fetch_add(1, Ordering::SeqCst);
    }
}

struct Program {
    network: Arc<Network>,
    input: Option<DuplexStream>,
    output: Lines<BufReader<DuplexStream>>,
    task: JoinHandle<()>,
}

impl Program {
    async fn start() -> Self {
        Self::start_allowing(Some(OWNER)).await
    }

    async fn start_allowing(allow: Option<&str>) -> Self {
        let network = Arc::new(Network::default());
        let (input, stdin) = duplex(1 << 20);
        let (stdout, output) = duplex(1 << 20);
        let allow = allow.map(|number| PhoneNumber::parse(number).unwrap());
        let engine = network.clone();
        let task = tokio::spawn(async move {
            app::run(
                stdin,
                stdout,
                allow,
                std::future::pending(),
                move |output| FakeEngine {
                    network: engine,
                    output,
                },
            )
            .await;
        });
        let mut program = Self {
            network,
            input: Some(input),
            output: BufReader::new(output).lines(),
            task,
        };
        let ready = program.event().await;
        assert_eq!(
            (&ready["type"], &ready["protocol"]),
            (&json!("ready"), &json!(1))
        );
        program
    }

    async fn send(&mut self, command: Value) {
        self.send_line(&command.to_string()).await;
    }

    async fn send_line(&mut self, line: &str) {
        let input = self.input.as_mut().unwrap();
        input.write_all(line.as_bytes()).await.unwrap();
        input.write_all(b"\n").await.unwrap();
    }

    async fn event(&mut self) -> Value {
        let line = timeout(Duration::from_secs(300), self.output.next_line())
            .await
            .expect("an event")
            .unwrap()
            .expect("stdout is open");
        serde_json::from_str(&line).unwrap()
    }

    /// The next event that is not sound.
    async fn news(&mut self) -> Value {
        loop {
            let event = self.event().await;
            if event["type"] != "audio" {
                return event;
            }
        }
    }

    async fn call(&mut self, id: &str) {
        self.send(json!({"type": "call", "callId": id, "to": OWNER, "ringTimeoutMs": 45000}))
            .await;
        assert_eq!(self.news().await, state(id, "dialing"));
    }

    async fn answered_call(&mut self, id: &str) {
        self.call(id).await;
        self.dialed().await;
        self.network.say(LineEvent::Ringing);
        assert_eq!(self.news().await, state(id, "ringing"));
        self.network.say(LineEvent::Answered);
        assert_eq!(self.news().await, state(id, "answered"));
        self.network.say(LineEvent::MediaReady);
    }

    /// Waits until the fake network has a line to steer.
    async fn dialed(&self) {
        while self.network.line.lock().unwrap().is_none() {
            sleep(Duration::from_millis(1)).await;
        }
    }

    /// Everything the program still says after stdin closes.
    async fn finish(mut self) -> Vec<Value> {
        drop(self.input.take());
        let mut rest = Vec::new();
        while let Some(line) = self.output.next_line().await.unwrap() {
            rest.push(serde_json::from_str(&line).unwrap());
        }
        self.task.await.unwrap();
        rest
    }
}

fn state(id: &str, state: &str) -> Value {
    json!({"type": "call", "callId": id, "state": state})
}

fn ended(id: &str, reason: &str) -> Value {
    json!({"type": "call", "callId": id, "state": "ended", "reason": reason})
}

fn assert_failed(event: &Value, id: &str, detail: &str) {
    assert_eq!(
        (&event["callId"], &event["state"], &event["reason"]),
        (&json!(id), &json!("ended"), &json!("failed")),
        "{event}"
    );
    let text = event["detail"].as_str().unwrap_or_default();
    assert!(text.contains(detail), "{event}");
}

const TONE_HZ: f64 = 440.0;

/// A tone that swells four times a second, like syllables. Opus takes a steady one for background
/// noise and fades it out.
fn tone(seconds: f64) -> Vec<u8> {
    let wave = |n: usize, hz: f64| (n as f64 * hz * std::f64::consts::TAU / 16_000.0).sin();
    (0..(seconds * 16_000.0) as usize)
        .map(|n| wave(n, TONE_HZ) * (1.0 + wave(n, 4.0)) * 6_000.0)
        .flat_map(|sample| (sample as i16).to_le_bytes())
        .collect()
}

fn samples(event: &Value) -> Vec<f64> {
    let bytes = STANDARD.decode(event["pcm"].as_str().unwrap()).unwrap();
    bytes
        .as_chunks::<2>()
        .0
        .iter()
        .map(|pair| f64::from(i16::from_le_bytes(*pair)))
        .collect()
}

fn loudness(samples: &[f64]) -> f64 {
    (samples.iter().map(|s| s * s).sum::<f64>() / samples.len().max(1) as f64).sqrt()
}

/// How much of the sound is at `hz`, from 0 to 1.
fn share_at(samples: &[f64], hz: f64) -> f64 {
    let (mut re, mut im) = (0.0, 0.0);
    for (n, sample) in samples.iter().enumerate() {
        let angle = n as f64 * hz * std::f64::consts::TAU / 16_000.0;
        re += sample * angle.cos();
        im += sample * angle.sin();
    }
    let energy: f64 = samples.iter().map(|s| s * s).sum();
    2.0 * (re * re + im * im) / (samples.len() as f64 * energy)
}

#[tokio::test(start_paused = true)]
async fn a_tone_goes_out_and_comes_back_through_the_real_codec() {
    let mut program = Program::start().await;
    program.answered_call("c1").await;
    let speech = tone(3.0);
    for chunk in speech.chunks(4_801) {
        let pcm = STANDARD.encode(chunk);
        program
            .send(json!({"type": "audio", "callId": "c1", "pcm": pcm}))
            .await;
    }
    let started = Instant::now();
    program
        .send(json!({"type": "hangup", "callId": "c1", "afterQueued": true}))
        .await;

    let mut heard = Vec::new();
    let end = loop {
        let event = program.event().await;
        if event["type"] != "audio" {
            break event;
        }
        heard.extend(samples(&event));
    };
    assert_eq!(end, ended("c1", "hangup_local"));
    // All of it was played at the speed of speech, then the call ended by itself.
    let took = started.elapsed().as_secs_f64();
    assert!((3.5..4.2).contains(&took), "{took}");

    // Loud to the end, not only at the start.
    let quarters: Vec<f64> = heard[..48_000].chunks(4_000).map(loudness).collect();
    assert!(quarters.iter().all(|&l| l > 2_000.0), "{quarters:?}");
    let middle = &heard[16_000..40_000];
    let share = share_at(middle, TONE_HZ);
    assert!(share > 0.5, "the tone is {share} of what came back");
    assert!(share_at(middle, 1_000.0) < 0.05);
    assert_eq!(program.network.hang_ups(), 1);
    assert_eq!(program.finish().await, Vec::<Value>::new());
}

#[tokio::test(start_paused = true)]
async fn clearing_makes_the_call_silent_at_once() {
    let mut program = Program::start().await;
    program.answered_call("c1").await;
    let pcm = STANDARD.encode(tone(20.0));
    program
        .send(json!({"type": "audio", "callId": "c1", "pcm": pcm}))
        .await;
    let mut played = Vec::new();
    while played.len() < 16_000 {
        played.extend(samples(&program.event().await));
    }
    assert!(loudness(&played[8_000..]) > 2_000.0);

    program
        .send(json!({"type": "clear_audio", "callId": "c1"}))
        .await;
    let mut after = Vec::new();
    while after.len() < 16_000 {
        after.extend(samples(&program.event().await));
    }
    // What was already on its way may still be heard: a quarter of a second at most.
    let rest = loudness(&after[4_000..]);
    assert!(rest < 50.0, "{rest}");
}

#[tokio::test(start_paused = true)]
async fn speech_sent_before_the_sound_connects_is_not_lost() {
    let mut program = Program::start().await;
    program.call("c1").await;
    program.dialed().await;
    program.network.say(LineEvent::Answered);
    assert_eq!(program.news().await, state("c1", "ringing"));
    assert_eq!(program.news().await, state("c1", "answered"));
    let pcm = STANDARD.encode(tone(1.0));
    program
        .send(json!({"type": "audio", "callId": "c1", "pcm": pcm}))
        .await;
    sleep(Duration::from_secs(3)).await;
    program.network.say(LineEvent::MediaReady);

    let mut heard = Vec::new();
    while heard.len() < 16_000 {
        heard.extend(samples(&program.event().await));
    }
    assert!(loudness(&heard[3_200..14_400]) > 2_000.0);
}

#[tokio::test(start_paused = true)]
async fn every_way_a_call_can_end_is_reported_once() {
    for (answered, end, reason) in [
        (false, LineEnd::Declined, "declined"),
        (false, LineEnd::Busy, "busy"),
        (false, LineEnd::NoAnswer, "no_answer"),
        (true, LineEnd::HungUp, "hangup_remote"),
    ] {
        let mut program = Program::start().await;
        if answered {
            program.answered_call("c1").await;
        } else {
            program.call("c1").await;
            program.dialed().await;
        }
        program.network.say(LineEvent::Ended(end));
        assert_eq!(program.news().await, ended("c1", reason));
        assert_eq!(program.finish().await, Vec::<Value>::new(), "{reason}");
    }

    let mut program = Program::start().await;
    program.answered_call("c1").await;
    let lost = LineEnd::Failed("The relay is gone.".into());
    program.network.say(LineEvent::Ended(lost));
    assert_failed(&program.news().await, "c1", "The relay is gone.");
}

#[tokio::test(start_paused = true)]
async fn a_phone_nobody_answers_stops_ringing() {
    let mut program = Program::start().await;
    program.call("c1").await;
    program.dialed().await;
    let started = Instant::now();
    program.network.say(LineEvent::Ringing);
    program.network.say(LineEvent::Ringing);
    assert_eq!(program.news().await, state("c1", "ringing"));
    assert_eq!(program.news().await, ended("c1", "no_answer"));
    assert_eq!(started.elapsed().as_secs(), 45);
    assert_eq!(program.network.hang_ups(), 1);
}

#[tokio::test(start_paused = true)]
async fn an_answered_call_without_sound_is_given_up() {
    let mut program = Program::start().await;
    program.call("c1").await;
    program.dialed().await;
    program.network.say(LineEvent::Answered);
    program.news().await;
    program.news().await;
    assert_failed(&program.news().await, "c1", "no sound");
    assert_eq!(program.network.hang_ups(), 1);
}

#[tokio::test(start_paused = true)]
async fn the_owners_number_is_the_only_one_that_rings() {
    let mut program = Program::start().await;
    for to in ["+15550100124", "15550100123", "", "+15550100123@g.us"] {
        program
            .send(json!({"type": "call", "callId": "c1", "to": to}))
            .await;
        assert_failed(&program.event().await, "c1", "not the one");
    }
    assert!(program.network.dialed.lock().unwrap().is_empty());
    program.call("c2").await;
    program.dialed().await;
    assert_eq!(*program.network.dialed.lock().unwrap(), ["15550100123"]);

    let mut program = Program::start_allowing(None).await;
    program
        .send(json!({"type": "call", "callId": "c1", "to": OWNER}))
        .await;
    assert_failed(&program.event().await, "c1", "No number is allowed");
    assert!(program.network.dialed.lock().unwrap().is_empty());
}

#[tokio::test(start_paused = true)]
async fn one_call_at_a_time_and_the_next_right_after() {
    let mut program = Program::start().await;
    program.answered_call("c1").await;
    program
        .send(json!({"type": "call", "callId": "c2", "to": OWNER}))
        .await;
    assert_failed(&program.news().await, "c2", "Another call");
    program
        .send(json!({"type": "call", "callId": "c1", "to": OWNER}))
        .await;
    assert_eq!(program.news().await["code"], "duplicate_call");
    program
        .send(json!({"type": "hangup", "callId": "c1"}))
        .await;
    assert_eq!(program.news().await, ended("c1", "hangup_local"));
    program.call("c3").await;
}

#[tokio::test(start_paused = true)]
async fn a_number_that_cannot_be_reached_fails_with_the_reason() {
    let mut program = Program::start().await;
    *program.network.dial_fails.lock().unwrap() = Some("This number is not on WhatsApp.".into());
    program.call("c1").await;
    assert_failed(&program.news().await, "c1", "not on WhatsApp");
}

#[tokio::test(start_paused = true)]
async fn hanging_up_while_dialling_withdraws_the_call() {
    let mut program = Program::start().await;
    *program.network.dial_takes.lock().unwrap() = Duration::from_millis(500);
    program.call("c1").await;
    program
        .send(json!({"type": "hangup", "callId": "c1"}))
        .await;
    assert_eq!(program.news().await, ended("c1", "hangup_local"));
    assert_eq!(program.network.hang_ups(), 1, "the phone would ring on");

    *program.network.dial_takes.lock().unwrap() = Duration::from_secs(60);
    program.call("c2").await;
    let asked = Instant::now();
    program
        .send(json!({"type": "hangup", "callId": "c2"}))
        .await;
    assert_eq!(program.news().await, ended("c2", "hangup_local"));
    assert!(asked.elapsed() < Duration::from_secs(2));
}

#[tokio::test(start_paused = true)]
async fn closing_stdin_ends_the_call_and_the_program() {
    let mut program = Program::start().await;
    program.answered_call("c1").await;
    let network = program.network.clone();
    let closed = Instant::now();
    let rest = program.finish().await;
    assert!(closed.elapsed() < Duration::from_secs(3));
    let news: Vec<_> = rest.iter().filter(|e| e["type"] != "audio").collect();
    assert_eq!(news, [&ended("c1", "hangup_local")]);
    assert_eq!(network.hang_ups(), 1);
    assert_eq!(network.shut_down.load(Ordering::SeqCst), 1);
}

#[tokio::test(start_paused = true)]
async fn closing_stdin_while_dialling_still_withdraws_the_call() {
    let mut program = Program::start().await;
    *program.network.dial_takes.lock().unwrap() = Duration::from_millis(750);
    *program.network.hang_up_takes.lock().unwrap() = Duration::from_millis(950);
    program.call("c1").await;
    let network = program.network.clone();
    let closed = Instant::now();
    assert_eq!(program.finish().await, [ended("c1", "hangup_local")]);
    assert!(closed.elapsed() < Duration::from_secs(3));
    assert_eq!(network.hang_ups(), 1);
}

#[tokio::test(start_paused = true)]
async fn the_call_ends_when_nobody_reads_the_events() {
    let mut program = Program::start().await;
    program.answered_call("c1").await;
    drop(program.output);
    program.task.await.unwrap();
    assert_eq!(program.network.hang_ups(), 1);
}

#[tokio::test(start_paused = true)]
async fn linking_commands_reach_the_engine() {
    let mut program = Program::start().await;
    program.send(json!({"type": "pair", "method": "qr"})).await;
    program
        .send(json!({"type": "pair", "method": "code", "phone": "+1 555 010 0199"}))
        .await;
    program.send(json!({"type": "cancel_pair"})).await;
    program.send(json!({"type": "unlink"})).await;
    for _ in 0..4 {
        assert_eq!(program.event().await["state"], "pairing");
    }
    let spare = PhoneNumber::parse("+15550100199").unwrap();
    assert_eq!(
        *program.network.links.lock().unwrap(),
        [
            LinkCommand::PairWithQr,
            LinkCommand::PairWithCode(spare),
            LinkCommand::CancelPair,
            LinkCommand::Unlink,
        ]
    );
    program
        .send(json!({"type": "pair", "method": "code", "phone": "0155"}))
        .await;
    assert_eq!(program.event().await["code"], "bad_number");
    assert_eq!(program.event().await["state"], "unlinked");
}

#[tokio::test(start_paused = true)]
async fn nonsense_is_reported_without_repeating_it() {
    let mut program = Program::start().await;
    for line in ["{", "[]", r#"{"type":"call","to":"+15550100123"}"#] {
        program.send_line(line).await;
        let event = program.event().await;
        assert_eq!(event["code"], "bad_command");
        assert!(!event.to_string().contains("5550100123"), "{event}");
    }
    program.send(json!({"type": "shutdown"})).await;
    program.task.await.unwrap();
}

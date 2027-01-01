//! The real engine: one linked WhatsApp account, through the unofficial whatsapp-rust library.

mod line;
mod link;
mod network;
pub mod state;

use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;

use tokio::sync::mpsc::{UnboundedSender, unbounded_channel};
use tokio::sync::oneshot;
use tokio::time::timeout;
use whatsapp_rust::{Client, Jid};

use crate::engine::{AudioPorts, Engine, LinkCommand};
use crate::output::Output;
use crate::phone::PhoneNumber;
use line::{CallSignal, WhatsAppLine};
use link::{LinkTask, Message};
use state::StateDir;

const READY_LIMIT: Duration = Duration::from_secs(10);
const LOOKUP_LIMIT: Duration = Duration::from_secs(15);
const OFFER_LIMIT: Duration = Duration::from_secs(20);

const NOT_LINKED: &str = "No WhatsApp account is linked.";
const NOT_CONNECTED: &str = "WhatsApp is not connected right now.";

pub struct WhatsApp {
    shared: Arc<Shared>,
    messages: UnboundedSender<Message>,
}

/// What the link task and the running call both touch.
#[derive(Default)]
struct Shared {
    account: Mutex<Account>,
    /// Where the call being placed hears from the other side.
    call_signals: Mutex<Option<UnboundedSender<CallSignal>>>,
}

#[derive(Clone, Default)]
enum Account {
    /// None yet, or one that is still being linked.
    #[default]
    Unlinked,
    /// Linked, with no client until the next attempt to connect.
    Offline,
    Linked(Arc<Client>),
}

impl Account {
    fn client(self) -> Result<Arc<Client>, &'static str> {
        match self {
            Self::Unlinked => Err(NOT_LINKED),
            Self::Offline => Err(NOT_CONNECTED),
            Self::Linked(client) => Ok(client),
        }
    }
}

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

impl WhatsApp {
    /// Connects the saved account, if there is one, and reports the link state either way.
    pub fn start(state: StateDir, output: Output) -> Self {
        let shared = Arc::new(Shared::default());
        let (messages, inbox) = unbounded_channel();
        let task = LinkTask::new(state, output, shared.clone(), messages.clone());
        tokio::spawn(task.run(inbox));
        Self { shared, messages }
    }
}

impl Engine for WhatsApp {
    type Line = WhatsAppLine;

    fn link(&self, command: LinkCommand) {
        let _ = self.messages.send(Message::Command(command));
    }

    async fn dial(&self, to: PhoneNumber, audio: AudioPorts) -> Result<WhatsAppLine, String> {
        let client = lock(&self.shared.account).clone().client()?;
        client
            .wait_for_session_ready(READY_LIMIT)
            .await
            .map_err(|_| NOT_CONNECTED)?;
        let peer = look_up(&client, &to).await?;

        // Before the offer goes out: an answer can arrive before `start` returns.
        let (sender, signals) = unbounded_channel();
        *lock(&self.shared.call_signals) = Some(sender);
        let voip = client.voip();
        // Opus, not the library's MLow: its MLow decoder drops the 10 ms frames that start each
        // stretch of speech, which loses the callee's first words (whatsapp-rust#1098).
        let offer = voip
            .call(&peer)
            .audio_opus(audio.mic, audio.speaker)
            .start();
        match timeout(OFFER_LIMIT, offer).await {
            Ok(Ok(handle)) => Ok(WhatsAppLine::new(handle, signals)),
            Ok(Err(error)) => Err(format!("WhatsApp could not place the call: {error}")),
            Err(_) => Err("WhatsApp did not accept the call in time.".into()),
        }
    }

    async fn shutdown(&self) {
        let (done, finished) = oneshot::channel();
        let _ = self.messages.send(Message::Shutdown(done));
        let _ = finished.await;
    }
}

/// The account behind a number. WhatsApp can know a number under a slightly different form (Brazil's
/// extra 9), so the answer is what gets called, not the question.
async fn look_up(client: &Client, to: &PhoneNumber) -> Result<Jid, String> {
    let asked = Jid::pn(to.digits());
    let contacts = client.contacts();
    let found = timeout(
        LOOKUP_LIMIT,
        contacts.is_on_whatsapp(std::slice::from_ref(&asked)),
    )
    .await
    .map_err(|_| "WhatsApp did not answer when asked about the number.")?
    .map_err(|error| format!("WhatsApp could not look the number up: {error}"))?;
    match found.into_iter().next() {
        Some(account) if account.is_registered => Ok(if account.jid.is_pn() {
            account.jid
        } else {
            asked
        }),
        _ => Err("This number is not on WhatsApp.".into()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_linked_account_without_a_connection_is_not_called_unlinked() {
        assert_eq!(Account::default().client().err(), Some(NOT_LINKED));
        assert_eq!(Account::Offline.client().err(), Some(NOT_CONNECTED));
    }
}

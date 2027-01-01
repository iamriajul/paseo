use std::path::PathBuf;
use std::process::exit;

use paseo_whatsapp_call::phone::PhoneNumber;
use paseo_whatsapp_call::whatsapp::WhatsApp;
use paseo_whatsapp_call::whatsapp::state::{StateDir, private_files};
use paseo_whatsapp_call::{app, logging};
use tokio::signal::unix::{SignalKind, signal};

const USAGE: &str = "usage: paseo-whatsapp-call --state-dir DIR [--allow +NUMBER]";

struct Options {
    state_dir: PathBuf,
    allow: Option<PhoneNumber>,
}

#[tokio::main]
async fn main() {
    private_files();
    let options = match options(std::env::args().skip(1)) {
        Ok(options) => options,
        Err(problem) => fail(2, &problem),
    };
    logging::init();
    let state = match StateDir::open(&options.state_dir) {
        Ok(state) => state,
        Err(error) => fail(1, &format!("cannot use the state directory: {error}")),
    };
    app::run(
        tokio::io::stdin(),
        tokio::io::stdout(),
        options.allow,
        stop_signal(),
        |output| WhatsApp::start(state, output),
    )
    .await;
    // Returning would wait for the thread that is blocked reading stdin.
    exit(0);
}

fn options(mut args: impl Iterator<Item = String>) -> Result<Options, String> {
    let mut state_dir = None;
    let mut allow = None;
    while let Some(arg) = args.next() {
        match arg.as_str() {
            "--version" => {
                println!("{}", env!("CARGO_PKG_VERSION"));
                exit(0);
            }
            "--state-dir" => state_dir = args.next().map(PathBuf::from),
            "--allow" => {
                let number = args.next().as_deref().and_then(PhoneNumber::parse);
                allow = Some(
                    number
                        .ok_or("--allow needs a number with its country code, like +15550100123")?,
                );
            }
            _ => return Err(USAGE.into()),
        }
    }
    Ok(Options {
        state_dir: state_dir.ok_or(USAGE)?,
        allow,
    })
}

async fn stop_signal() {
    let (Ok(mut terminate), Ok(mut interrupt)) = (
        signal(SignalKind::terminate()),
        signal(SignalKind::interrupt()),
    ) else {
        return std::future::pending().await;
    };
    tokio::select! {
        _ = terminate.recv() => {}
        _ = interrupt.recv() => {}
    }
}

fn fail(code: i32, problem: &str) -> ! {
    eprintln!("{problem}");
    exit(code)
}

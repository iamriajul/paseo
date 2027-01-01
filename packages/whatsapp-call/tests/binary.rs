//! The built program itself, without an account, so without a connection to WhatsApp.

use std::io::{BufRead, BufReader, Read};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

fn start(state: &PathBuf) -> Child {
    Command::new(env!("CARGO_BIN_EXE_paseo-whatsapp-call"))
        .arg("--state-dir")
        .arg(state)
        .args(["--allow", "+15550100123"])
        .env_clear()
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .unwrap()
}

#[test]
fn it_reports_its_state_guards_its_directory_and_exits_with_its_parent() {
    let state = std::env::temp_dir().join(format!("paseo-call-binary-{}", std::process::id()));
    let mut first = start(&state);
    let mut lines = BufReader::new(first.stdout.take().unwrap()).lines();
    let version = env!("CARGO_PKG_VERSION");
    assert_eq!(
        lines.next().unwrap().unwrap(),
        format!(r#"{{"type":"ready","protocol":1,"version":"{version}"}}"#)
    );
    assert_eq!(
        lines.next().unwrap().unwrap(),
        r#"{"type":"link","state":"unlinked"}"#
    );

    let second = start(&state).wait_with_output().unwrap();
    assert_eq!(second.status.code(), Some(1));
    assert!(String::from_utf8_lossy(&second.stderr).contains("another program is using it"));

    drop(first.stdin.take());
    let asked = Instant::now();
    let status = first.wait().unwrap();
    assert!(status.success(), "{status}");
    assert!(asked.elapsed() < Duration::from_secs(3));
    let mut log = String::new();
    first.stderr.unwrap().read_to_string(&mut log).unwrap();
    assert_eq!(log, "");
    std::fs::remove_dir_all(&state).unwrap();
}

#[test]
fn it_refuses_a_bad_command_line() {
    for args in [
        &[][..],
        &["--state-dir", "/tmp/x", "--allow", "123"],
        &["--help"],
    ] {
        let run = Command::new(env!("CARGO_BIN_EXE_paseo-whatsapp-call"))
            .args(args)
            .output()
            .unwrap();
        assert_eq!(run.status.code(), Some(2), "{args:?}");
        assert!(run.stdout.is_empty());
    }
}

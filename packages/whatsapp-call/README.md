# paseo-whatsapp-call

The program the Paseo daemon starts to ring you on WhatsApp. It links one WhatsApp account, a spare number, and places one voice call at a time to one number, yours. The daemon supplies the sound and gets the sound back.

It is a Rust crate and not an npm workspace: `npm install` and the other packages do not touch it.

It uses [whatsapp-rust](https://github.com/oxidezap/whatsapp-rust), an unofficial library. WhatsApp can suspend accounts that use unofficial apps, so link a number you can lose.

## What it does not do

- It calls no number except the one in `--allow`. Without `--allow` it calls nobody.
- It sends no messages. Incoming messages are not stored, logged or marked as read, and the history WhatsApp offers after linking is not downloaded.
- It leaves incoming calls alone: they ring on your phone as usual.
- It connects to WhatsApp only. `src/whatsapp/network.rs` refuses relay addresses outside the public internet and web requests to other hosts, and it ignores proxy settings in the environment. The chat connection goes to `web.whatsapp.com`, which the library has built in.

## Running it

```
paseo-whatsapp-call --state-dir DIR [--allow +15550100123]
```

`DIR` holds the account's keys, unencrypted. The program makes it `0700` and every file in it `0600`, and refuses to start when another copy is using it.

It reads JSON commands from stdin and writes JSON events to stdout, one per line. Logs go to stderr. They contain no phone numbers, linking codes or message content. `RUST_LOG` may be a plain level, up to `info`.

### Commands

| Command                                                        | Meaning                                                                                |
| -------------------------------------------------------------- | -------------------------------------------------------------------------------------- |
| `{"type":"pair","method":"qr"}`                                | Start linking with a QR code.                                                          |
| `{"type":"pair","method":"code","phone":"+…"}`                 | Start linking with an 8-letter code for that number.                                   |
| `{"type":"cancel_pair"}`                                       | Stop linking.                                                                          |
| `{"type":"call","callId":"…","to":"+…","ringTimeoutMs":45000}` | Ring. The time is kept between 5 and 120 seconds.                                      |
| `{"type":"audio","callId":"…","pcm":"<base64>"}`               | Queue sound: 16-bit little-endian mono, 16 kHz, any length up to ten minutes in total. |
| `{"type":"clear_audio","callId":"…"}`                          | Drop the queued sound.                                                                 |
| `{"type":"hangup","callId":"…","afterQueued":true}`            | Hang up, after the queued sound when `afterQueued` is true.                            |
| `{"type":"unlink"}`                                            | Log out of WhatsApp and delete the keys.                                               |
| `{"type":"shutdown"}`                                          | End a running call and exit. Closing stdin does the same.                              |

### Events

| Event                                            | Meaning                                                                                                                                        |
| ------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------- |
| `{"type":"ready","protocol":1,"version":"…"}`    | The first line.                                                                                                                                |
| `{"type":"link","state":"…"}`                    | `unlinked`, `pairing` (with `qr` or `code`, and `expiresAt`), `connecting`, `connected` (with `account`) or `logged_out`. One follows `ready`. |
| `{"type":"call","callId":"…","state":"…"}`       | `dialing`, `ringing`, `answered`, `ended`.                                                                                                     |
| `{"type":"audio","callId":"…","pcm":"<base64>"}` | Sound from the phone, in the same format.                                                                                                      |
| `{"type":"error","code":"…","message":"…"}`      | Something went wrong. With a `callId` it is about that call.                                                                                   |

Each `call` command gets exactly one `ended`, with a `reason`: `hangup_local`, `hangup_remote`, `declined`, `busy`, `no_answer` or `failed`. `failed` carries a `detail` written for people. `answered` always follows a `ringing`.

The program ends a call by itself in two cases: no sound has arrived 25 seconds after the answer, or nothing has arrived from the phone for 45 seconds.

## The pinned library

`Cargo.toml` pins commit `d7a209fb` of 31 December 2026, and not the v0.9.0 release before it.

| What went wrong in calls                                                                                                                      | Fixed in   | In v0.9.0 |
| --------------------------------------------------------------------------------------------------------------------------------------------- | ---------- | --------- |
| The caller never hears the phone ([#1098](https://github.com/oxidezap/whatsapp-rust/issues/1098))                                             | `9b9fdb7e` | yes       |
| An answered call is dropped when another of the callee's devices stops ringing ([#2466](https://github.com/oxidezap/whatsapp-rust/pull/2466)) | `21a1b6e1` | no        |

`d7a209fb` was the newest commit on which every check of the library's own CI passed.

**Opus, not MLow.** The library can speak two sound formats. Its decoder for MLow, WhatsApp's own, returns silence for the 10 ms packets that phones send at the start of speech, so your first words go missing. Calls therefore offer Opus. MLow stays built in for a phone that insists on it.

**Still open upstream.** Calls can stay on "Connecting" without sound when the spare number is registered on the same phone that is being called ([hermes-whatsapp-voice#40](https://github.com/ashwanthbalakrishnan5/hermes-whatsapp-voice/issues/40)). No commit fixes this. The report's author suspects the shared phone, and has not proved it. Register the spare number on another phone if you can.

To move the pin, change `rev` in both places in `Cargo.toml`, run `cargo update -p whatsapp-rust`, and read the library's changes for new network destinations, build scripts, git dependencies, started programs and `unsafe` code in its `voip` directories.

## Building

CI builds it: `.github/workflows/whatsapp-call-helper.yml` runs on pull requests that touch this directory. `scripts/build-release.sh` is the same build by hand, and needs Docker.

The tests need no WhatsApp account. `tests/program.rs` runs the whole program on a fake phone network, with the real Opus encoder and decoder between its two ends. Nothing here proves a call through WhatsApp itself: that takes a linked account and a phone.

To release, raise `version` in `Cargo.toml`, merge, and run the workflow on `main`. It builds again, attests the files and publishes `whatsapp-call-v<version>` as a prerelease, which keeps it out of `releases/latest`, where the app and the daemon look for Paseo updates. A published version is never replaced, because the daemon checks the files against checksums in this repository.

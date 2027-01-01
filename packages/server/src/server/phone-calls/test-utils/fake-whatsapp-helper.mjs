#!/usr/bin/env node
// Speaks the call program's protocol without WhatsApp. The last digit of the dialed number picks
// what the other phone does, and a file put into the state directory does one thing later:
//   scan       the phone scans the QR code or types the code
//   hang-up    the user hangs up
//   crash      the program dies
//   log-out    WhatsApp ends the link
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { createInterface } from "node:readline";

const ACCOUNT = "+15550100";
const argument = (name) => process.argv[process.argv.indexOf(name) + 1];
const stateDirectory = argument("--state-dir");
const allowed = process.argv.includes("--allow") ? argument("--allow") : null;
const file = (name) => path.join(stateDirectory, name);
const session = file("session");

const send = (event) => process.stdout.write(`${JSON.stringify(event)}\n`);
const sendLink = (state, more = {}) => send({ type: "link", state, ...more });
const log = (entry) => appendFileSync(file("commands.log"), `${JSON.stringify(entry)}\n`);

let call = null;
let isPairing = false;

function endCall(reason, detail) {
  if (!call) return;
  const { callId } = call;
  call = null;
  send({ type: "call", callId, state: "ended", reason, detail });
}

function dial({ callId, to, ringTimeoutMs }) {
  call = { callId };
  if (to !== allowed) return endCall("failed", "That number is not allowed");
  const at = (ms, step) => setTimeout(() => call?.callId === callId && step(), ms);
  send({ type: "call", callId, state: "dialing" });
  at(20, () => send({ type: "call", callId, state: "ringing" }));
  if (to.endsWith("2")) return at(100, () => endCall("declined"));
  if (to.endsWith("3")) return at(Math.min(ringTimeoutMs, 300), () => endCall("no_answer"));
  if (to.endsWith("4")) return at(100, () => endCall("busy"));
  at(200, () => {
    call.answeredAt = Date.now();
    send({ type: "call", callId, state: "answered" });
  });
}

function onCommand(command) {
  const { pcm, ...rest } = command;
  log(pcm === undefined ? rest : { ...rest, bytes: Buffer.from(pcm, "base64").length });
  switch (command.type) {
    case "pair":
      isPairing = true;
      return sendLink("pairing", {
        ...(command.method === "qr" ? { qr: "fake-whatsapp-qr" } : { code: "ABCD-EFGH" }),
        expiresAt: Date.now() + 60_000,
      });
    case "cancel_pair":
      isPairing = false;
      return sendLink("unlinked");
    case "call":
      return dial(command);
    case "hangup":
      return endCall("hangup_local");
    case "unlink":
      rmSync(session, { force: true });
      return sendLink("unlinked");
    case "clear_audio":
      return send({ type: "error", code: "bad_audio", message: "Nothing was queued." });
    case "shutdown":
      process.exit(0);
  }
}

/** The user makes a sound for this long after picking up, and is silent from then on. */
const SOUND_MS = 600;
const silence = Buffer.alloc(640);
const tone = Buffer.alloc(640);
for (let i = 0; i < 320; i += 1) tone.writeInt16LE(Math.round(9000 * Math.sin(i / 6)), i * 2);

function took(name) {
  if (!existsSync(file(name))) return false;
  rmSync(file(name), { force: true });
  return true;
}

setInterval(() => {
  if (call) {
    const pcm = Date.now() - call.answeredAt < SOUND_MS ? tone : silence;
    send({ type: "audio", callId: call.callId, pcm: pcm.toString("base64") });
  }
  if (isPairing && took("scan")) {
    isPairing = false;
    writeFileSync(session, ACCOUNT);
    sendLink("connecting");
    sendLink("connected", { account: ACCOUNT });
  }
  if (took("hang-up")) endCall("hangup_remote");
  if (took("log-out")) {
    rmSync(session, { force: true });
    send({ type: "error", code: "account_suspended", message: "WhatsApp suspended this number." });
    sendLink("logged_out");
  }
  if (took("crash")) process.exit(3);
}, 20);

createInterface({ input: process.stdin })
  .on("line", (line) => onCommand(JSON.parse(line)))
  .on("close", () => process.exit(0));

log({ type: "started", allowed, environment: Object.keys(process.env).sort() });
send({ type: "ready", protocol: 1, version: "fake" });
if (existsSync(session)) {
  sendLink("connecting");
  sendLink("connected", { account: readFileSync(session, "utf8") });
} else {
  sendLink("unlinked");
}

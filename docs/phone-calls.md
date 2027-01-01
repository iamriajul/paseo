# Phone calls

An agent can ring the user on WhatsApp. The live voice model does the talking, and the agent gets the decisions and the transcript as a message. The code is in `packages/server/src/server/phone-calls`, the settings page in `packages/app/src/phone-calls`. Calls are off until the user turns them on under **Settings > Calls**.

## The path of a call

1. An agent calls `call_user` with a title, the background and its questions. The tool returns a call id at once.
2. `rules.ts` checks the user's rules: calls on, this agent allowed, quiet hours, daily limit. They are checked again when a waiting call gets its turn. One call runs at a time, with a minute between two agents' calls.
3. `phone-call.ts` opens the voice, then rings through the channel.
4. `conversation.ts` runs the talk and decides when it is over.
5. `report.ts` writes the outcome, and it goes through the agent's durable message queue, which wakes an idle agent.

`call_user` is offered whenever CLIProxyAPI is set up and the host can call, also while calls are off. Then it refuses and says why. An agent that is already running does not see a tool that appears later.

The user's **Call me now** ignores the rules for agents and does not count against the daily limit.

## The voice opens before the phone rings

Opening a live voice takes two to three seconds. Opened at pick-up, the user would hear silence for that long and hang up. Opened at the first ring, a voice that turns out to be used up leaves a missed call. So it opens first, and the phone does not ring without one. An unanswered call costs the ring time and a few seconds of voice allowance.

A `429` from either model means that the ChatGPT account has nothing left. Voice shares its allowance with Codex agents on the same account, so this can happen without a single call. The outcome says until when, from the refusal or else from the Gateway's `/v1/quota`. A call that could not be made does not count against the daily limit.

## Ending a call

GPT Live takes no tools, so it cannot report that it is done. It can hand work over, and that is the signal. The prompt allows four hand-overs, told apart by their first word:

| Word       | Meaning                                                                          |
| ---------- | -------------------------------------------------------------------------------- |
| `FINISHED` | Every question is settled. The rest of the text is the summary of the decisions. |
| `QUESTION` | The brief has no answer to what the user asked. It is noted for the agent.       |
| `LATER`    | The user wants the call at another time.                                         |
| `MACHINE`  | A recording picked up.                                                           |

GPT Realtime writes these words. GPT Live does not: it hands over the user's own last words, such as "Yes, that is right", and does so before that turn is in the transcript. So a small text model judges the call (`judge.ts`), the same one that [cleans up voice typing](cliproxyapi.md#polish-and-translate). From the questions and the transcript it says whether everything is settled, the user wants a later call, or the call is still open, and writes the summary. It works in any language. It is asked:

- when a hand-over has none of the words. Settled ends the call. A question is noted for the agent. A mere "yes" is not.
- when nobody has spoken for 4 seconds, once for each time something new was said.
- when the call ended without a summary: the user hung up, the time was up or the voice was lost.

Without a verdict in time, a hand-over without a word counts as a question, and the report says that nobody summed the call up instead of claiming that it was not settled.

- `FINISHED` before the user has spoken once per question is answered with a request to check, once. Before the user has spoken at all it is never accepted.
- When nobody speaks for 15 seconds the model is asked to finish or to ask whether the user is there. After two such requests the call ends.
- Silence is measured on the user's own sound (`caller-ear.ts`). GPT Live sometimes never reports that the user stopped talking.
- A voice that drops is opened again with the conversation so far, twice at most.
- A call ends after 15 minutes. The model is told two minutes earlier.

What the user said counts as their own words. The summary is a model's, and the message to the agent says that the transcript wins.

## The call program

WhatsApp is reached through `packages/whatsapp-call`, a Rust program that uses an unofficial library. It is a separate process because it talks to the outside with somebody else's protocol: it gets `HOME`, `PATH`, `LANG`, `TZ` and `RUST_LOG`, none of Paseo's settings or keys, and refuses every number but the one in `--allow`.

- The daemon downloads it from this repository's releases when a number is first linked. `whatsapp/helper-release.ts` holds the version and the SHA-256 of each file. The file is checked again at every start.
- It runs while a number is linked, not only during a call. WhatsApp drops linked devices that stay away, and a link that ended is then noticed before it is needed.
- It starts again after 1, 2, 4 and up to 60 seconds when it stops.
- It locks its session, so the daemon waits for the old process to end before it starts a new one.
- It runs on Linux x64 and arm64. Elsewhere the settings page says so and agents do not get the tool.

Two things outside the code decide whether a call works, and the page tells the user both:

- **The spare number belongs on another phone than the one being called.** One person reports calls stuck on "Connecting" when both accounts are on the same phone. The cause is not proven. The program ends such a call after 25 seconds without sound and says so.
- **The spare number belongs in the user's contacts.** WhatsApp's "Silence unknown callers" keeps the phone quiet otherwise.

`channel.ts` is the boundary. Everything above it knows a link, a ring, sound both ways and a hang-up, and nothing about WhatsApp.

To run another build, set `PASEO_WHATSAPP_CALL_HELPER` to its path. The tests set it to `phone-calls/test-utils/fake-whatsapp-helper.mjs`, which speaks the same protocol.

## What is stored

`$PASEO_HOME/phone-calls`, readable by its owner only:

- `calls.json`: the settings, the linked number, and the last 50 calls with their transcripts. A call that was running when Paseo stopped is still open here, and the next start tells its agent.
- `whatsapp/`: WhatsApp's session. Whoever has it can use the linked account.
- `bin/`: the downloaded program.

Phone numbers and what is said are not logged.

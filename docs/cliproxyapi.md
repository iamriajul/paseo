# CLIProxyAPI

Point Paseo at one [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI) and every supported harness offers its advertised models. No per-provider `extends` entries, no harness config-file edits.

## Configure

Add one section to `config.json` (`$PASEO_HOME/config.json`):

```json
{
  "agents": {
    "cliproxyapi": {
      "enabled": true,
      "baseUrl": "http://cliproxyapi-host:8317",
      "apiKey": "sk-..."
    }
  }
}
```

`baseUrl` accepts the Claude form (`http://cliproxyapi-host:8317`) or the Codex/OpenCode form with a `/v1` suffix; Paseo normalizes it and appends `/v1` where a harness needs it. `PASEO_CLIPROXYAPI_BASE_URL` and `PASEO_CLIPROXYAPI_API_KEY` override the file when set, and either one enables CLIProxyAPI without the flag.

Restart the daemon after changing the routing. New models on an unchanged CLIProxyAPI need no restart: use the provider's `Refresh` button to re-run discovery.

## What each harness gets

| Harness  | Discovery                                                                      | Launch                                                                                        | Model IDs                                       |
| -------- | ------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------- | ----------------------------------------------- |
| Claude   | Anthropic `/v1/models`, decoded to raw IDs, appended to the manifest           | Gateway URL + token injected under explicit provider env                                      | Raw slugs (`grok-4.6`, `gpt-5.6-luna`)          |
| Codex    | Codex `?client_version` catalog, hidden rows skipped, appended to `model/list` | `paseo:cliproxyapi` provider passed to `codex app-server` as `-c` overrides                   | Bare slugs; routing comes from `model_provider` |
| OpenCode | Same Anthropic rows as Claude, as `cliproxyapi/<slug>`                         | Injected `cliproxyapi` provider record (openai-compatible adapter, models map from live rows) | `cliproxyapi/<slug>`                            |
| OMP      | Live from the binary: `LITELLM_*` env exposes a `litellm` provider             | `LITELLM_BASE_URL` + `LITELLM_API_KEY` injected under explicit provider env                   | `litellm/<slug>`                                |

The Gateway applies only to the base `claude`, `codex`, `opencode`, and `omp` providers, and only when the provider has no routing of its own:

- Claude opts out when its override sets `ANTHROPIC_BASE_URL`, `ANTHROPIC_API_KEY`, or `ANTHROPIC_AUTH_TOKEN` (direct accounts, Z.AI, Qwen, work profiles).
- Codex opts out when its override sets `OPENAI_BASE_URL`.
- OpenCode always qualifies: the injected record is additive under a new provider ID and never reroutes existing providers. A user-defined `provider.cliproxyapi` wins entirely.
- OMP opts out when its override sets `LITELLM_BASE_URL` or `LITELLM_API_KEY`.
- Derived providers (`extends`) never inherit Gateway routing.

Discovery failures are non-fatal everywhere: the base catalog stays, and a warning names the phase. Detection runs only for auto-discovered custom endpoints: an `X-CPA-*` response header proves the Gateway, and when headers are absent (observed on current Gateways) the `claude-fable-5-dd-` id rewrite or the Codex `models` envelope proves it behaviorally instead. Anything else is left alone with a `missing_fingerprint` warning, so non-Gateway endpoints keep working. First-party routing skips detection — configuring the Gateway is the proof. A derived Codex provider that points at a Gateway gets Codex discovery too, through the same gates.

## Claude launch contract

Gateway models launch with raw decoded IDs through the standard Claude path, plus:

- Context/output/auto-compact env use the window CPA advertises for discovered ids that are not in the Claude manifest. First-party ids stay on the manifest: the 200k row, its separate `[1m]` variant, and Opus 5.5 at 1M. models.dev fills only fields the CPA row omitted. A row with no window and an ambiguous models.dev hit keeps the soft "configure metadata" warning; the warning opens that model's metadata form.
- Claude injection is per model. A session gets `ANTHROPIC_BASE_URL` and `ANTHROPIC_AUTH_TOKEN` only when CLIProxyAPI advertised that model. `[1m]` is a harness context flag on the same id, so an advertised `claude-opus-4-8` also routes `claude-opus-4-8[1m]`. A manifest model it did not list launches with the local Claude Code login. A hand-added custom model it did not list does the same.
- Codex routes a slug through CLIProxyAPI when the gateway advertised it, including a first-party slug Codex also lists. A slug the gateway did not advertise keeps the local login, and that process does not receive the gateway `OPENAI_*` env.
- Codex picks the provider per process. Since Codex 0.166, `turn/start` fails with `modelProviderMismatch` ("This chat uses paseo:cliproxyapi, but your current provider is openai") when the thread's provider differs from the one `codex app-server` started with, and thread `config` does not change the process's provider. So the session's app-server starts with `-c model_provider=...` and the provider's fields for the model it launches with. Resume passes the same routed provider, so a local-login thread is not moved onto the gateway. A chat cannot switch between a gateway model and a local-login model mid-conversation; Codex refuses it. OpenCode and OMP were already per model: CLIProxyAPI rows are `cliproxyapi/<slug>` and `litellm/<slug>`.
- Codex models use the context window advertised by CLIProxyAPI. Discovered models and base models overlay the advertised window in the catalog, write a merged `codex-model-catalog.json` for `codex app-server` (preventing fallback model clamping to 272k / 258k usable), supply `model_context_window` in thread config, and preserve the full context window in usage tracking.
- Custom non-family models pin the five family/subagent vars (`ANTHROPIC_DEFAULT_*_MODEL`, `CLAUDE_CODE_SUBAGENT_MODEL`) to the selected model. User-set values win; first-party models are untouched.
- Image attachments check known `inputModalities`: a model known to be text-only gets a local-file path hint instead of image blocks. Unknown modalities keep forwarding images.
- Mid-session switches the SDK control plane rejects (`Couldn't confirm model ...`) relaunch the query on the resumed session with the new model.
- Per-model effort levels come from the Codex-shape catalog (`?client_version`), not from the Anthropic `/v1/models` shape, which carries no effort data. A model the catalog lists gets exactly the levels it advertises; a model it does not list keeps the full custom set. Ultra Code rides on `xhigh`, so it goes when `xhigh` does.
- Claude is told the gateway model's real name and capabilities through `ANTHROPIC_CUSTOM_MODEL_OPTION_*` and `ANTHROPIC_DEFAULT_FABLE_MODEL_*`. Without them Claude Code does not recognize the id, assumes every effort level is supported, and attributes commits to Fable. The capability list carries the same `max_effort` / `xhigh_effort` tokens Claude Code's own model catalog uses.
- Web search (`WebSearch` tool) is allowed for gateway-routed custom models when the gateway explicitly advertises `cpa_capabilities.claude_web_search === true` (supported on internal/managed CLIProxyAPI builds responding to `X-CPA-Client: paseo` or `User-Agent: claude-cli/paseo`). When absent, false, or on public/older proxies that omit the field, Paseo appends `WebSearch` to `disallowedTools` to prevent ungrounded or failing side-queries. The setting refreshes with catalog discovery (no mid-session probing). Terminal shims cannot enforce per-model tool policy; this applies to the agent path.

## Boot and gateway outages

The daemon resolves provider catalogs before it resumes anything that was running when it went down, so a power-loss resume launches against a warm catalog rather than an empty one. Without that ordering a gateway model falls back to Claude Code's assumed 200K window and the resumed transcript is compacted against that wrong ceiling.

Catalog responses are cached under `$PASEO_HOME/cache/cliproxyapi/`, one file per request URL. Discovery prefers a live catalog; it falls back to the cache only when the gateway answered with no models, and logs that it did. With neither a live nor a cached catalog, the daemon logs that gateway models will assume 200K, because that is the failure a user would otherwise only discover as a silent compaction.

Set `PASEO_DISABLE_GATEWAY_CACHE=1` to skip the cache entirely. Both vitest configs set it, so suites never write a gateway cache into a real `$PASEO_HOME`.

Phone calls use the same models with another prompt. [phone-calls.md](phone-calls.md) has the rest.

## Out of scope

- `[1m]` variant synthesis, Fast mode for non-manifest models, and `supportedModels()` control-plane reads.

## Quota

The composer meter's details show the CLIProxyAPI account serving the agent, with its quota for the agent's model, through the `cliproxyapi.quota.get` RPC (gated on `server_info.features.cliproxyapiQuota`) and the session route below. The daemon maps the Paseo model id to the CLIProxyAPI slug — raw for Claude (wire form decoded, `[1m]`/thinking suffixes stripped), bare for Codex, `cliproxyapi/` and `litellm/` prefixes stripped for OpenCode and OMP — and only queries when that provider is CLIProxyAPI-routed. Results cache for 60 seconds.

CLIProxyAPI builds that predate `/v1/quota` answer 404 with an empty body (observed live); current builds answer errors with a JSON envelope. Anything but a valid quota payload hides the section instead of showing an error. The result also says why, for the warm-up account check: `supported: false` for a plain 404 (no route), a 404 envelope is an answer with no accounts, and a transport failure, timeout, unparseable body or other error status sets `failed`.

### Accounts in the meter and the All accounts window

The meter details show one account: the one the session route names, matched to its quota row by masked label and provider name (the daemon's warm-up check matches the same way). Below it, one line counts the other accounts that can serve the model, and "All accounts…" opens the window. The details listed every account until a gateway with 12 accounts ran the desktop card off the screen; the card now also caps its height at the window height and scrolls. The native wide tooltip takes no presses, so it shows the count without the button.

The window (`packages/app/src/gateway-quota/all-accounts-dialog.tsx`) is a dialog on desktop and a sheet on the phone, like Session insights. Its model picker defaults to the agent's model and lists every model the agent's provider catalog marks as served by the gateway: discovered rows carry `metadata.source: "cliproxyapi"`, and Claude manifest rows the gateway also advertises carry `metadata.cliproxyapiAdvertised`. Picking a model reads `cliproxyapi.quota.get` for it, so no agent is needed and no protocol change was. While the picker shows the agent's own model, the session's account sits on top with a "Serving this agent" badge, whatever its state; on any other model no account is pinned or badged. The rest follow: usable accounts (least used first), then blocked ones (soonest back first), each with its cooldown end or the reset of its used-up windows. The window does not say which account the next new agent gets: the gateway picks it, Paseo cannot know it, and any guess goes stale at once.

## Latest request

The context-meter tooltip shows a "CLIProxyAPI latest request" section beside the quota section, reading `cliproxyapi.stats.get` (gated on `server_info.features.cliproxyapiStats`). It maps the model id with the same slug resolver quota uses and hits `/v1/last-request-stats`, which reports token and timing stats for the last request that model served.

The section is a label/value table: first token, generating, then — below a rule — the derived total, throughput, and how long ago the request ran. The rule separates what the Gateway measured from what Paseo computes from it, which is how the reader sees that throughput is computed over generation time alone and not the total.

It is read only while the tooltip is open, polled every 3s (`GATEWAY_STATS_POLL_MS`). Opening the tooltip starts the poll and closing it stops the interval with it, so a closed tooltip costs nothing. The poll exists because a throughput figure someone is watching should visibly move; the section is still scoped to the _last_ request rather than an aggregate, so the numbers re-render to the same model on every tick and a model that stops being served stops producing new rows.

Everything that is not a usable 200 record — a model that has not run, a provider that is not CLIProxyAPI-routed, a Gateway build without the route — hides the section. There is no in-body empty state to distinguish those cases, so they render identically.

The route was `/v1/last-request-tps` through CLIProxyAPI v8.0.901 and became `/v1/last-request-stats` in v8.0.902 — it reports more than throughput. The body is unchanged and the old path is not served, so a Gateway older than v8.0.902 answers 404 for both names. Assume the route is absent until you have probed the Gateway you run: the Gateway reachable while this shipped answered 401 on `/v1/quota` and an empty 404 here.

## Serving account

The context-meter details show "Served by" with the CLIProxyAPI account serving the agent's session, and the newest account switch, through `cliproxyapi.session_route.get` (gated on `server_info.features.cliproxyapiSessionRoute`).

The timeline names the account above the prompts it answered: above the first prompt, and above every prompt answered by a different account than the turn before ("Served by B · switched from A (quota, 429)"). When that switch made a request write the whole context again inside the cache window, the line ends in "cache lost", and the cache insights list that request as "miss · account switched" instead of "dropped while warm". A miss after the cache window is the expiry's on both surfaces: the line names the switch without "cache lost", and insights say "expired", because the cache was gone whichever account answered.

The lookup key is the session id CLIProxyAPI derives from each harness's own headers, so Paseo injects nothing:

| Harness  | Header the harness sends                    | Gateway session id    |
| -------- | ------------------------------------------- | --------------------- |
| Claude   | `X-Claude-Code-Session-Id`                  | `claude:<session id>` |
| Codex    | `session_id` (the thread id)                | `codex:<thread id>`   |
| OpenCode | `X-Session-Id` (for non-OpenCode providers) | `header:<session id>` |
| OMP      | none Paseo can reproduce                    | not shown             |

A Claude native fork sends its root session's id, not its own, so the Gateway keeps it on the account whose cache holds the context the two share; its "Served by" is that session's route. See [claude-native-fork](fork-decisions.md#claude-native-fork).

The Gateway records each request on its usage bus asynchronously, so the daemon checks two seconds after a turn ends, once per turn, and only for a session on a model the Gateway routes. It never polls. Each change is saved on the agent (`gatewayAccounts`, the newest 12 on the snapshot) and in the prompt-cache journal (all of them, for insights), so a restart neither loses nor repeats one. The daemon charges a switch with the first request it recorded at or after the switch, when that request missed (`findGatewaySwitchMiss`, with two seconds of slack for clock drift). The app places a change above the latest prompt sent before it, with five seconds of slack; a change during a turn the user did not write (a warm-up ping, a restart's resume) goes above the user's next prompt, the first the new account answers for them. A native fork looks up its root's route, so its first record starts at the fork's creation rather than when the root's account began. The account label is the masked name `/v1/quota` shows; config API keys show as `config:<provider>[<hash>]`.

`/v1/session-route` shipped in CLIProxyAPI v8.0.941. Older Gateways answer 404, and the section and account lines stay hidden, the same as quota. Cache warm-up skips every warm-up for agents such a Gateway routes, since nothing can say which account serves them.

## Warm-up and blocked accounts

Cache warm-up checks the account serving the agent right before every warm-up. When that account cannot serve (a used-up quota window, cooldown, gone from the model's quota list), when the Gateway already moved the session to another account, or when Paseo cannot confirm any of it (the Gateway does not answer, does not track the session, or has no `/v1/session-route`), Paseo sends nothing and lets the cache expire: the warm-up would be rejected or would write the whole context cold on another account. An unanswered check is read again 20 seconds later while a warm-up could still land in time. The pill reads `paused`, the popover says why, and Session cache insights put the reason on the miss where the cache expired. Only an agent the Gateway does not route warms unchecked, and routing is decided per model: a Claude model CLIProxyAPI did not advertise launches with the local login ([Claude launch contract](#claude-launch-contract)), so its session warms without the check. See [cache-warm-blocked-account](fork-decisions.md#cache-warm-blocked-account).

## Terminal tabs

The table above covers Paseo-managed agents. A terminal tab runs the harness as an ordinary child process, so the agent path injects nothing there. With a Gateway configured, Paseo writes three shims into a shim directory under `$PASEO_HOME` — `harness-shims`, or `cmd-shims` on Windows where the wrappers are `.cmd` — and puts that directory on terminal PATH:

| Harness  | Shim applies                                                                                 | Opt-out                                                |
| -------- | -------------------------------------------------------------------------------------------- | ------------------------------------------------------ |
| Claude   | `ANTHROPIC_BASE_URL`, `ANTHROPIC_AUTH_TOKEN`, `CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY=1` | terminal `ANTHROPIC_*`, or a settings.json `env` block |
| Codex    | `OPENAI_*` plus a `model_providers.cliproxyapi` map, which Codex only accepts from argv      | terminal `OPENAI_BASE_URL` or `OPENAI_API_KEY`         |
| OpenCode | `OPENCODE_CONFIG_CONTENT` with a `provider` map carrying the `cliproxyapi` record            | terminal `OPENCODE_CONFIG_CONTENT`                     |
| OMP      | none — `LITELLM_BASE_URL` / `LITELLM_API_KEY` go straight into the terminal env              | terminal `LITELLM_*` env                               |

The opt-out is all-or-nothing per harness: a shim either injects its whole env and argv or none of it. Partially applying one would strand a terminal's own credentials against the gateway's endpoint — a codex terminal exporting its own `OPENAI_API_KEY` would keep that key while its endpoint was rerouted. A terminal that already routes a harness keeps doing so, which is the terminal-side spelling of the agent path's rules above.

Shims rather than plain env, for two reasons. Codex only reads `model_providers` from argv, so env cannot route it at all; and injected env would put three gateway credentials in front of every unrelated process in the shell. The shim removes its own directory from PATH before exec'ing the real binary, so only the harness invocation sees the injection — and because that strip uses `$0`, a shim reached by bare name (`claude`, as typed in a terminal) resolves past itself correctly.

`PASEO_CLIPROXYAPI_DISABLE_SHIM=1` runs one invocation against the real binary with nothing injected:

```bash
PASEO_CLIPROXYAPI_DISABLE_SHIM=1 claude
```

Shims are rewritten on every terminal create, so editing `agents.cliproxyapi` reaches new terminals without a daemon restart. Already-open terminals keep the gateway they started with.

**Claude's settings.json wins.** An `env` block in `~/.claude/settings.json` overrides the shim, because the harness applies it after inheriting process env. The shim is a default, not an override: it helps when no file conflicts, and does nothing when one does. If you set `ANTHROPIC_BASE_URL` there, terminal Claude keeps using it — which is usually what you want, and is the same reason the file-based route is left alone.

`CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY` is an undocumented internal flag (verified against the binary, not a published contract). It makes Claude read `/v1/models` at `[Bootstrap]` so the TUI model picker lists Gateway slugs. If a future Claude release drops it, terminal model discovery regresses and the shim's env becomes inert; the rest of the routing still works.

**A Claude terminal gets the endpoint and the key, and nothing else.** No context window, no output limit, no per-model capability metadata — the shim cannot supply them, because Claude only asks `/v1/models` for a model's id and description and treats anything it does not recognise as a 200k model. The agent path can set the window because it knows the model before launch; a TUI session picks the model afterwards, and Claude reads no per-model window from a Gateway. So a Gateway model with a 1M window still runs at 200k in a terminal, and `CLAUDE_CODE_MAX_CONTEXT_TOKENS` does not change that on its own — Claude reads it only under `DISABLE_COMPACT`. Expect this to stay until Claude grows a surface for it.

OpenCode's shim sets `OPENCODE_CONFIG_CONTENT` to a config document whose `provider` map carries the `cliproxyapi` record. The wrapper is load-bearing: OpenCode deep-merges its config sources in order, keyed on the schema's top-level names, so a bare `{cliproxyapi: …}` has no `provider` key to merge into and the provider never registers. A document that does carry `provider` joins the user's existing map instead of replacing it, which is why the shim can route OpenCode without touching the user's config files.

That merge runs after the user's config files, so a `provider.cliproxyapi` written in `opencode.json` loses to the shim's record — the reverse of the agent path, where the user's record wins. Exporting `OPENCODE_CONFIG_CONTENT` in the terminal is the way to keep yours.

The shim registers the provider with an empty `models` map. The agent path populates the live catalog; a terminal session gets the provider but picks its model from OpenCode's own picker.

Resolving routing writes the shims to disk, so it can fail — an unwritable `$PASEO_HOME`, a full disk. Terminal creation catches that and opens the terminal without routing, logging a warning. A terminal that loses its gateway is recoverable; a terminal that will not open is not.

## Image generation

Every agent with Paseo tools gets `generate_image` while CLIProxyAPI is set up, whatever its provider or model. The daemon calls `/v1/images/generations`, or `/v1/images/edits` when the agent passes input images, so the agent never sees the Gateway key.

- With no `model`, it picks the newest `gpt-image-*` from `/v1/models`, and the plain id over a variant such as `-flare`. An explicit `model` is passed through, so any image model the Gateway serves works.
- The full-size file goes to `$PASEO_HOME/paseo-attachments`. The agent gets a copy within provider image limits.
- Claude, Codex, OpenCode, Pi and OMP adapters already put tool-result images into the chat. ACP and plugin providers do not, so their agents get a Markdown line to include in the reply.
- One request may take 290 s. Codex ends a tool call at its own limit whatever progress the tool reports, so Paseo's server entry sets `tool_timeout_sec`.

## Speech-to-text (dictation)

Voice typing (`features.dictation.stt`) and Voice mode listening (`features.voiceMode.stt`) can use `provider: "cliproxyapi"` in Settings → Voice or `config.json` (or `PASEO_DICTATION_STT_PROVIDER=cliproxyapi`). Paseo sends recordings to `${baseUrl}/v1/audio/transcriptions` using the configured `agents.cliproxyapi` gateway credentials and defaults the model to `chatgpt-transcribe` (override with `model` or `PASEO_CLIPROXYAPI_STT_MODEL` for any OpenAI-compatible transcription model CLIProxyAPI serves).

## Polish and Translate

The voice typing buttons Polish and Translate, and Translate in the composer's + menu, send the draft to `/v1/chat/completions` when no custom metadata endpoint is set up. The daemon picks from `/v1/models`: the newest Haiku, then Gemini Flash, then GPT mini or nano, moving on when one fails. A Gateway without a small model gets the first text model it lists. All tries share 25 s.

## Live voice

With `features.voiceMode.live.enabled`, Voice mode is a call with a live voice model instead of speech-to-text, agent, text-to-speech. The code is in `packages/server/src/server/voice-live`.

The model does the talking and hands work to the agent as an ordinary message, so starting a call does not reload the agent or change its prompt. When the agent's turn ends, its final message goes back to the model, which says it in a sentence or two. A request made while the agent works steers the running turn.

GPT Live goes first and GPT Realtime takes over when it is used up or cannot connect. What each needs from CLIProxyAPI:

| Model        | Routes                                                                   | Notes                                                           |
| ------------ | ------------------------------------------------------------------------ | --------------------------------------------------------------- |
| GPT Live     | `POST /v1/live`, then a WebSocket at `/v1/live/{call}`, and WebRTC audio | Needs a ChatGPT sign-in with voice left                         |
| GPT Realtime | WebSocket `/v1/realtime`                                                 | No WebRTC, so it also works where UDP to the Gateway is blocked |

GPT Live constraints that shape the code, none of them documented by OpenAI:

- Paseo names no model version. ChatGPT chooses it, and accepts any name in the request, even an invented one, so a name in a log or a request says nothing about the version in use.
- An open call counts against the plan in silence too, and the call route refuses the API's own standby. See [resting](#resting-a-quiet-call).
- The microphone must go over WebRTC, so the daemon is a WebRTC peer. The reply's sound comes back on the WebSocket and is played from there.
- Instructions are fixed when the call opens. ChatGPT replaces `instructions` with its own persona but keeps a `developer` message in `initial_items`. A session that names a voice, a language or tools is dropped.
- One context append holds at most 500 bytes. The model speaks what arrives as `speakable` by itself, and refuses `response.create`.
- A plan's voice limit answers `429 usage_limit_reached`. CLIProxyAPI picks the next sign-in on each try, so the daemon tries three times.

### Resting a quiet call

After `features.voiceMode.live.restAfterSeconds` (30 by default, 0 for never) in which nobody speaks, the daemon closes the call and listens with the local Silero detector instead. Voice mode stays on. GPT Realtime follows the same rule. `live-voice-conversation.ts` owns the states, `wake-listener.ts` the detector.

- The detector starts one second before the call closes and has to be running first. A host without it keeps the call open, because the user could not wake it, and logs that.
- Speech opens a new call with the kept history. Opening takes 2 to 3 s, so what was said meanwhile is held, with about half a second before the first word. GPT Live gets it at the pace it was spoken: nobody has tested what its WebRTC side makes of faster audio. Later pauses are left out until the model has caught up. GPT Realtime takes the held audio at once.
- Speech has to last 300 ms to wake a call, against 800 ms for the detector's normal use. At 800 ms a lone "yes" does nothing.
- A result, a failure or an approval request of the agent opens a call and is spoken. Progress notes do not. A result that arrives during a rest is given without its request id, because the id belongs to the closed call.
- The daemon log has `Live voice call resting`, `Live voice call waking` and, when GPT Live reports it, `Live voice call usage` with `audioDurationMs`.

### When a call drops

`Live voice call dropped` carries the close code and reason. CLIProxyAPI passes on the code OpenAI closed with, and sends `1011: relay closed` itself when its own connection to OpenAI broke. Paseo's keepalive, audio pacing and appends are not known to cause either. Paseo opens the call again by itself.

The WebRTC connection goes to the address in CLIProxyAPI's answer: ChatGPT's own, or CLIProxyAPI's when `live-media-relay` is on. The daemon needs outbound UDP to it.

## Out of scope

- Pi: verified env-deaf. `OPENAI_BASE_URL`/`ANTHROPIC_BASE_URL` are ignored at inference (bogus endpoints still reach vendor APIs), the model list is a static bundled catalog, and custom endpoints require `models.json` in the agent dir — a config file. No `--config` overlay flag and no project-level `models.json` exist.
- Copilot: audited closed. All 65 CLI flags carry no endpoint option, `~/.copilot/config.json` holds first-launch state only, the binary's env keys are paths/update/home, and auth is device-flow. Models come from the Copilot service.
- ACP catalog (38 CLIs): no shared override surface. Each CLI owns its endpoint and auth, and most speak vendor-native protocols the Gateway does not serve. Paseo already passes provider `env` through to every ACP child process, so a CLI with a documented env override can be pointed per-provider today; there is nothing generic for first-party routing to inject.
- App settings UI for CLIProxyAPI: config file plus env only. The existing provider Refresh and Add Model flows cover discovery and manual entries.

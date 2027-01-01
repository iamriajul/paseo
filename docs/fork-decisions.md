# Fork decisions

Every behaviour this fork changes inside official Paseo files, and the command that
proves each one still works.

The fork is a rebase queue: `main` is the upstream release tag we track, plus one
commit per change. The commits hold the code; this file holds the why and the proof.

After rebasing onto a new upstream release, run:

```bash
npm run fork:verify
```

That runs every command below and names any decision that did not survive the rebase.
`scripts/fork-verify.mjs` parses this file directly, so there is no second copy to keep
in sync — edit a decision here and the runner picks it up.

Changing an official file? Add a section here with a command that fails without your
change. A decision with no command is a decision nothing protects.

## claude-custom-context-window

**honor custom-model context window for auto-compact**

additionalModels/profile contextWindowMaxTokens is source of truth; set CLAUDE_CODE_MAX_CONTEXT_TOKENS and CLAUDE_CODE_AUTO_COMPACT_WINDOW with overwrite; match gateway-prefixed and case-insensitive ids; do not shrink the Paseo meter below the configured window

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/providers/claude/models.test.ts packages/server/src/server/agent/providers/claude/agent.env.test.ts --bail=1
```

## composer-track-pills

**fork tracks as composer pills**

The composer track bar renders fork pills alongside upstream controls. The official heartbeat pill keeps run, pause and resume, with editing and deletion on the same row. ForkAgentTracks adds provider heartbeats, background tasks and prompt cache. Schedules query key is host identity only.

v0.7.2 pulls host-connection (and `__DEV__`) into `use-schedules`. Root `npx vitest` does not apply the app config, so run the app files through the app workspace.

```bash
npx vitest run packages/protocol/src/background-tasks-schema.test.ts packages/protocol/src/provider-heartbeats-schema.test.ts --bail=1
npm test --workspace=@getpaseo/app -- src/panels/agent-tracks.test.ts src/heartbeats/track-presentation.test.ts src/background-tasks/track-presentation.test.ts src/hooks/use-schedules.test.ts --bail=1
```

## pdf-file-preview

**PDF files open in a built-in PDF panel**

v0.14.0 replaced the file pane's `FilePreviewBody` with a catalog of file panels (`packages/app/src/file-panels/`), and only plugins could claim binary files. The fork adds `builtin:pdf` to the catalog's rendering panels, so a `.pdf` opens in `PdfPreview` (react-pdf on web, react-native-pdf on phones) through `useFileUrl`. It is a `fallback` panel (`file-panels/resolve.ts`): it opens a PDF only when no plugin panel claims it, and Settings > Files never offers it, so upstream's plugin file panel specs hold unchanged. It sat ahead of plugin panels at first; that made every PDF plugin ask on open and replaced Source in Settings. Its title and icon live in `file-panels/choice/presentation.ts`. The loading spinner goes to the PDF libraries as a plain render function (`renderPdfLoadingIndicator`) on phones and as an element on web, never as a component: react-native-pdf calls `renderActivityIndicator` from a class render, and the React Compiler gives every component-named function a memo-cache hook, so v0.14.900 crashed the Android app on every PDF open. Vitest does not run the compiler, so the proof is a grep.

```bash
npm test --workspace=@getpaseo/app -- src/file-panels/fork-builtin-panels.test.ts --bail=1
grep -q '"builtin:pdf": PdfPanel' packages/app/src/file-panels/builtin.tsx
grep -q 'renderActivityIndicator={renderPdfLoadingIndicator}' packages/app/src/components/pdf-preview.native.tsx
```

## office-file-preview

**render Word, Excel, and PowerPoint in the file pane**

The daemon labels the Open XML extensions with their media types, and the `builtin:office` file panel renders those files on every platform, as a fallback a plugin panel overrides (see `pdf-file-preview`). Web paints into the page. Phone builds load the same renderers in a WebView, one document per format, from generated `office-preview-webview-*-html.ts` files. The build script resolves the Node polyfills `util` and `events` by path, so the app declares both as devDependencies: they used to arrive through other packages, and after the v0.14.0 sync `util` was gone and the script failed on a clean `npm ci`. A daemon that still sends application/octet-stream is recognized by extension. Legacy .doc and .ppt stay unavailable. The panel's extension list in `file-panels/catalog.ts` follows `OFFICE_PREVIEW_FORMATS` in `file-explorer/office.ts`. PowerPoint clears pptx-preview's black wrapper and fails a deck the library parses to no slides (`components/office-preview-pptx.web.ts`); the phone WebView inlines that renderer, so regenerate `office-preview-webview-*-html.ts` with `npm run build:office-preview-webview --workspace=@getpaseo/app` after changing it.

```bash
npm test --workspace=@getpaseo/app -- src/file-explorer/office.test.ts src/file-panels/fork-builtin-panels.test.ts src/components/office-preview-pptx.test.ts --bail=1
grep -q 'pptx-preview parsed no slides' packages/app/src/components/office-preview-webview-pptx-html.ts
node -e 'const d=require("./packages/app/package.json").devDependencies;process.exit(d.util&&d.events?0:1)'
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/file-explorer/service.test.ts --bail=1 -t "advertises Office document types"
```

## media-file-preview

**audio and video files play in the file pane, with seeking, over every connection**

Upstream's file panel catalog has no media panel, so every `.mp4`, `.webm`, `.mov` or `.mp3` showed "Binary preview unavailable". The fork adds `builtin:media` (`file-panels/media/`), a fallback panel like `pdf-file-preview`, for the formats in `media/formats.ts`. It does not read the file whole: `fs.download.open` takes an optional `offset` and `length` for a file (`messages.ts`, `workspace-files-session.ts`), advertised as `server_info.features.downloadRange`, and the panel reads only the ranges the player asks for. Web and Electron play through a service worker scoped to `/media-stream/` (`packages/app/public/media-stream/`), which turns the player's Range requests into those reads. Electron's `paseo://` scheme needs `allowServiceWorkers` in `packages/desktop/src/app-scheme.ts` for that; without it registration fails with "The URL protocol of the current origin ('paseo://app') is not supported". iOS and Android stream the file into the app cache and play it with `expo-video`, a new native dependency. How it fits together, and why, is in [File preview](file-preview.md#audio-and-video).

Official blocks every `paseo:` subframe in Electron (`will-frame-navigate` in `main.ts`, since December 2026), so a page an agent wrote cannot embed the app. The player's document is such a subframe, and with it blocked the host was never asked for a byte. `isAllowedSubframeUrl` lets that one page through.

```bash
npm test --workspace=@getpaseo/app -- src/file-panels/fork-builtin-panels.test.ts src/file-panels/media/range.test.ts src/file-panels/media/range-reader.test.ts --bail=1
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/session/files/workspace-files-session.test.ts -t "byte range" --bail=1
grep -q '"builtin:media": MediaPanel' packages/app/src/file-panels/builtin.tsx
grep -q "downloadRange: true" packages/server/src/server/websocket-server.ts
grep -q "allowServiceWorkers: true" packages/desktop/src/app-scheme.ts
npx vitest run packages/desktop/src/app-scheme.test.ts --bail=1
grep -q "isAllowedSubframeUrl(event.url)" packages/desktop/src/main.ts
grep -q '"expo-video"' packages/app/package.json
test -f packages/app/public/media-stream/sw.js
```

## file-tab-actions

**a file tab shows its changes, downloads or shares its file, and caps whole-file previews**

Upstream's file tab has no actions of its own: seeing what an agent changed in an open file meant finding it in Changes, and downloading it meant finding it in Files. Every file tab now ends its toolbar with Show changes, when Changes lists the file (with its added and removed lines, from the diff subscription Changes uses), and Download, which is Share on iOS and Android (`file-panels/actions.tsx`, `file-pane/actions.ts`). Text panels put them in `TextFileToolbar`; the tab draws a toolbar above every other panel (`file-pane/pane.tsx`). Image, PDF and Office read the whole file into memory before showing anything, so past 64 MB on web and 32 MB on phones they show "too large to preview here" and Download instead (`file-panels/whole-file-limit.ts`). Details are in [File preview](file-preview.md#the-file-tabs-toolbar). The tab reads the same diff subscription as Changes, so a retained Changes tree can list a file the chat names; `file-editing.spec.ts` clicks an inline path inside the assistant's reply for that reason.

```bash
npm test --workspace=@getpaseo/app -- src/file-pane/actions.test.ts src/file-panels/whole-file-limit.test.ts --bail=1
grep -q "<FileTabActionButtons />" packages/app/src/file-panels/source/toolbar.tsx
grep -q "useFileTabActions" packages/app/src/file-pane/pane.tsx
```

## highlight-more-languages

**Source and diffs highlight shell, SQL, TOML, Dockerfile, Kotlin, Ruby and Lua**

`packages/highlight/src/parsers.ts` upstream has no grammar for those languages, so scripts, Dockerfiles, `Cargo.toml` and SQL showed as plain text in Source and in diffs. The fork maps them to `@codemirror/legacy-modes` through `StreamLanguage`, the way upstream already handles Swift and Dart, and matches `Dockerfile`, `Containerfile`, `Gemfile`, `Rakefile` and their kin by name. The package is already a dependency, so nothing new ships.

```bash
npm test --workspace=@getpaseo/highlight -- src/__tests__/parsers.test.ts src/__tests__/highlighter.test.ts --bail=1
```

## table-json-file-preview

**CSV and TSV open as a table, JSON as a foldable tree**

Upstream shows `.csv`, `.tsv` and `.json` only as source, which is unreadable for a minified JSON file or a wide CSV, on a phone above all. The fork adds `builtin:table` and `builtin:json` (`file-panels/table/`, `file-panels/json/`), text panels with a preview beside Source like Markdown. Both are fallback panels like `pdf-file-preview`, but Source, the floor for every text file, used to count as a claim in `withoutFallbacks` (`file-panels/resolve.ts`), so a text fallback could never open. Source no longer counts; a plugin that claims `.json` still gets the plugin-or-Source question it got before. `file-editing.spec.ts` opens a large `package-lock.json` to test Source, so it switches to Source first.

```bash
npm test --workspace=@getpaseo/app -- src/file-panels/fork-builtin-panels.test.ts src/file-panels/table/parse.test.ts src/file-panels/json/model.test.ts src/file-panels/json/plurals.test.ts --bail=1
```

## log-file-tail

**a `.log` file opens on its end and follows it as it grows**

Upstream opens a log in Source, which reads the whole file and shows its start, and refuses it past 50 MB on web and 10 MB on phones. The fork adds `builtin:log` (`file-panels/log/`), a fallback text panel that reads the last 256 KB with the byte-range read from `media-file-preview`, then only the bytes appended since, and earlier chunks on request. Source stays a tap away when the file fits its budget: `TextFilePanel` takes an `onShowTail` view and `TextFileToolbar` a list of views (`source/panel.tsx`, `source/toolbar.tsx`). How the tail reads, and why lines do not wrap, is in [File preview](file-preview.md#log-files).

```bash
npm test --workspace=@getpaseo/app -- src/file-panels/log/tail.test.ts src/file-panels/native-text-decoding.test.ts src/file-panels/fork-builtin-panels.test.ts --bail=1
grep -q '"builtin:log": LogPanel' packages/app/src/file-panels/builtin.tsx
```

## image-formats-and-utf16-text

**SVG and AVIF show on phones, BMP, ICO and AVIF open as images, UTF-16 files open as text**

React Native's `Image` decodes no SVG on iOS or Android and no AVIF before iOS 16 and Android 12, so the image panel showed nothing for them on phones. `ZoomableImage` draws through `zoomable-viewport/platform-image.tsx`, which uses `expo-image` on phones (already a dependency) and React Native's `Image` on web. The daemon now types `.bmp`, `.ico` and `.avif` as images and the image panel claims them. UTF-16 files showed "Binary preview unavailable" because their NUL bytes fail every UTF-8 check: the daemon reads the BOM and names the encoding in the file version's optional `textEncoding`, keeping `kind: "binary"` for apps that would decode it as UTF-8 (`COMPAT(utf16Text)` in `file-explorer/service.ts`), and the app decodes and saves it in that encoding (`file-panels/file/text-encoding.ts`).

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/file-explorer/service.test.ts -t "UTF-16" --bail=1
npm test --workspace=@getpaseo/app -- src/file-panels/file/text-encoding.test.ts src/file-panels/file/handle.test.ts src/file-panels/native-text-decoding.test.ts --bail=1
grep -q 'from "expo-image"' packages/app/src/components/zoomable-viewport/platform-image.tsx
```

## attention-window-focus

**heartbeat appVisible follows window focus, not document visibility**

client heartbeats report getIsAppActivelyVisible() so fullscreen Space swipes (document still visible, window unfocused) do not suppress attention

```bash
npx vitest run packages/app/src/utils/app-visibility.test.ts --bail=1 -t "fullscreen Space swipe"
```

## preload-window-focus-cache

**the preload keeps one OS-focus cache for the window**

`getIsAppActivelyVisible` falls back to `getCurrentWindow().isFocused()` when `document.hasFocus()` is false, so a webview guest holding focus still counts as in use. The fork's first version created the cache inside `getCurrentWindow()`, seeded `true`, and the renderer calls `getCurrentWindow()` on every check, so it always read the seed: a blurred window counted as focused, "Bring Paseo to the front" fired only when the document was hidden, and every call leaked a listener. The cache and its single listener now live at module scope in `packages/desktop/src/preload.ts`.

```bash
npm test --workspace=@getpaseo/desktop -- src/preload-window-focus.test.ts --bail=1
```

## bring-to-front-quick-toggle

**"Bring Paseo to the front" has a sidebar toggle and a per-agent override**

The desktop sidebar footer (`left-sidebar.tsx`) renders `SidebarBringToFrontToggle` before Help; it flips `attentionIntrusiveMode`, the setting under Settings → Permissions → Attention. Desktop agent tab menus (`workspace-tab-menu.ts`, rendered by `workspace-desktop-tabs-row.tsx`) carry an `agent-bring-to-front` entry for the Default / Always / Never submenu from `useAgentBringToFrontMenu`; the mobile tab menu never receives it and skips the kind. The planner applies the agent's override before the global setting. Why the override is device-local, and the behaviour rules, are in the [attention design](superpowers/specs/2026-07-26-intrusive-desktop-attention-design.md#per-agent-override-and-sidebar-toggle).

```bash
npm test --workspace=@getpaseo/app -- src/utils/attention-interrupt-plan.test.ts src/screens/workspace/workspace-tab-menu.test.ts --bail=1 -t "bring"
grep -q '<SidebarBringToFrontToggle />' packages/app/src/components/left-sidebar.tsx
grep -q 'entry.kind === "agent-bring-to-front"' packages/app/src/screens/workspace/workspace-desktop-tabs-row.tsx
```

## macos-focus-steal

**macOS attention focus steals from other Spaces**

focusing the desktop window on darwin calls app.focus({ steal: true }) before win.show/focus so three-finger Space swipe can bring Paseo forward

```bash
npx vitest run packages/desktop/src/features/window-focus.test.ts --bail=1
```

## mermaid-prose-tags

**neutralize mermaid placeholder tags instead of rejecting the diagram**

neutralizeDisallowedTags replaces disallowed tag opens with U+2039 before containsUnsafeMermaidSource so prose like <canonical URL> does not discard the whole diagram; real tags still fail closed; url() check requires word boundary and forbids whitespace before the opening parenthesis (CSS url() forbids whitespace; prose like 'URL (' does not); numeric HTML character entities (like &#35;) decode before tag checking so safe symbols are allowed while entity-smuggled tags fail closed; self-closing <i/> tags are not counted as unclosed. Do not rewrite a trailing `<i`/`<br` prefix — v0.7.2 streams those labels and a mid-tag ‹ swap clears the SVG. An unclosed `<i>` is still unsafe (mock streaming splits `Done["<i>Done</i>"]` into 4-char slices).

Fences tagged `mmd`, `mermaid-js` or `mermaidjs` render as diagrams too (`isMermaidFenceLanguage` in `fence/mermaid/segments.ts`, used by the native segment splitter and the web code-block renderer).

```bash
npx vitest run packages/app/src/components/markdown/fence/mermaid/source-policy.test.ts --bail=1
npm test --workspace=@getpaseo/app -- src/components/markdown/fence/mermaid/segments.test.ts --bail=1
```

## claude-native-fork

**Claude native fork from a chat message**

assistant stream/footer/menu can native-fork a Claude session at a boundary (Codex forks its own way, see [codex-native-fork](#codex-native-fork)); wrapSessionProvider forwards resolveNativeForkUpToMessageId so the live session still resolves transcript UUIDs. AgentStreamView's memo must still compare turnPresentation and pendingMessageSubmissions — dropping those freezes the working footer after a disconnect. A fork names its root session in `X-Claude-Code-Session-Id` on every request, warm-ups included (Claude provider option `sessionAffinityId`, set by `nativeForkAgent` and inherited by a fork of a fork). Claude Code would send the fork's own new id, and CLIProxyAPI session-affinity would then bind the fork to a fresh account, so its first request rewrites the whole context it shares with its source instead of reading it from that account's cache. The "Served by" lookup and the timeline's account lines follow the same id. A `create_agent` child or schedule target of a fork does not inherit the id (`inheritableProviderOptions`): a fresh session shares no cached prefix, so the pin would only stack the family on one account and repeat every account switch in each agent's timeline.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/provider-registry-wrap.test.ts packages/server/src/server/agent/providers/claude/native-fork.test.ts packages/server/src/server/agent/gateway/session-route.test.ts --bail=1
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/providers/claude/agent.test.ts -t "root session" --bail=1
grep -q "sessionAffinityId: gatewayRoutedSessionId(source)" packages/server/src/server/agent/agent-manager.ts
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/mcp-server.test.ts -t "native fork" --bail=1
npx vitest run packages/app/src/agent-stream/fork-strategy.test.ts packages/protocol/src/messages.native-fork.test.ts --bail=1
sed -n '/^const STREAM_VIEW_SHALLOW_PROPS = /,/^]/p' packages/app/src/agent-stream/view.tsx | grep -Fq '"turnPresentation"'
sed -n '/^const STREAM_VIEW_SHALLOW_PROPS = /,/^]/p' packages/app/src/agent-stream/view.tsx | grep -Fq '"pendingMessageSubmissions"'
sed -n '/^const STREAM_VIEW_SHALLOW_PROPS = /,/^]/p' packages/app/src/agent-stream/view.tsx | grep -Fq '"onOpenUrlInBrowserTab"'
grep -Fq 'for (const prop of STREAM_VIEW_SHALLOW_PROPS)' packages/app/src/agent-stream/view.tsx
grep -Fq 'if (left[prop] !== right[prop])' packages/app/src/agent-stream/view.tsx
```

## codex-native-fork

**Codex native fork from a chat message, through `thread/fork`**

Codex sessions report `supportsNativeFork`, so the fork menu's native fork and fork onto another model work on them. Side questions do not: they need Claude Code's read-only hook, so the app checks the provider as well ([side-questions](#side-questions)). `AgentManager.nativeForkAgent` asks the session to fork when it implements `forkNativeSession`, and keeps the Claude SDK route otherwise; the fork is resumed as an agent of the source's provider. `forkCodexThreadAtMessage` (`providers/codex/native-fork.ts`) finds the turn holding the boundary reply in the thread's history and calls `thread/fork` with `lastTurnId` (inclusive), or without it when the reply is in the latest turn. A Codex that ignores `lastTurnId` would hand back the whole thread, so after an earlier-point fork the fork's turn count is checked and a longer fork is refused with "update Codex".

The fork runs in a second, short-lived `codex app-server` on the session's own launch (`openSideClient`), not in the source's. An app-server that forks a thread stays that thread's writer until it exits: on Codex 0.167 `thread/unsubscribe` answers `notSubscribed` and `thread/loaded/list` still lists the fork ten seconds later, and the fork's own agent then fails to resume it with "already has an active writer". The side process forks from the rollout on disk, so the source may be mid-turn, and exits before the fork's agent resumes it.

Unlike a Claude fork, a Codex fork sets no `sessionAffinityId`: Codex sends its own thread id to the gateway, so the fork's "Served by" is its own route. A fork on another model keeps the source process's model provider when the fork is made; a model the gateway routes differently is refused by Codex on the fork's first turn ([Claude launch contract](cliproxyapi.md#claude-launch-contract)).

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/providers/codex/native-fork.test.ts --bail=1
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/agent-manager.test.ts -t "native fork of a non-Claude" --bail=1
grep -q "supportsNativeFork: true" packages/server/src/server/agent/providers/codex-app-server-agent.ts
grep -q "forkNativeSession: inner.forkNativeSession" packages/server/src/server/agent/provider-registry.ts
```

The real-binary proof is the local e2e "natively forks a thread through an earlier reply" in `codex-app-server-agent.local.e2e.test.ts`, which needs `codex` on PATH and a fake upstream it starts itself.

## browser-localhost-tunnel

**workspace partitions with shared non-localhost cookies, tcpTunnel, and localhost links open in workspace Browser**

Browser tabs isolate storage by server, workspace, route and profile. Legacy workspace-only data stays untouched because its server is unknown. Sign in to localhost again. Default local partitions share only non-localhost cookies. daemon advertises tcpTunnel and mounts browser-preview before the service proxy; assistant localhost links open in that workspace Browser instead of the client machine; the real initial URL is assigned at webview creation so the guest reads it at birth, and post-registration forces one loadURL while still blank (covering the tunnel path needing the ready proxy and aborted first commits); blank taken residents reload the same way, because remounts and guest-replacing reparents otherwise strand the webview on about:blank; direct re-registration skips setProxy when already direct, because re-applying it after the guest attached kills the first navigation exactly like the tunnel path already guarded; tcp-tunnel frames carry the opening source so delivery proofs authorize OpenResult/Data replies, without which every tunnel open connects but its reply never reaches the client

```bash
npx vitest run packages/desktop/src/features/browser-cookies.test.ts packages/desktop/src/features/browser-profile.test.ts packages/desktop/src/features/browser-webviews/index.test.ts packages/app/src/utils/localhost-url.test.ts --bail=1
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/tcp-tunnel-forwarder.test.ts --bail=1
npx vitest run packages/desktop/src/features/browser-loopback-direct.test.ts --bail=1
```

## browser-tab-load-recovery

**a Browser tab that fails to load shows why and recovers instead of staying black**

Agent tabs (`browser_new_tab`) load in a parked resident webview before any pane listens. When that first load failed (dev server not listening yet, tunnel not ready), nothing recorded it, Electron drew an empty guest, and the pane that mounted later reused the resident without reloading because its `src` was set. `resident-webviews.ts` now records main-frame failures from creation and the pane shows them on mount; the pane covers a failed or crashed guest with `BrowserLoadFailure` (retry, backoff auto-retry for connection errors, immediate retry on host reconnect) and parks the webview so the card is visible. The loopback proxy answers a failed page load with a readable, self-retrying error page instead of an empty 502. Four races are fixed at the source: `ensureResidentBrowserWebview` no longer parks a webview a pane is presenting; attached registration retries when `getWebContentsId()` throws at `did-attach` (the uncaught throw made `browser_new_tab` time out); proxy credentials match the guest by session partition, since its first request can beat `register-attached`; and a host declared local stays direct, because a pane re-registering without the flag flipped the session to the tunnel proxy and `closeAllConnections()` killed the load. See [Failures and recovery](browser-localhost-routing.md#failures-and-recovery).

```bash
npm test --workspace=@getpaseo/app -- --project browser src/desktop/browser/resident-webviews.browser.test.ts --bail=1
npm test --workspace=@getpaseo/app -- src/desktop/browser/pane/load-failure.test.ts --bail=1
npx vitest run packages/desktop/src/features/browser-loopback-proxy.test.ts packages/desktop/src/features/browser-loopback-direct.test.ts --bail=1
grep -q "BrowserLoadFailure" packages/app/src/desktop/browser/pane/index.electron.tsx
grep -q "guestUsesPartition" packages/desktop/src/main.ts
```

## workspace-loopback-links

**every link surface in a workspace opens localhost links in the workspace Browser**

Only chat messages had a localhost handler, so a localhost link in a question card, plan card, file preview or sheet went to the system browser. `useWorkspaceLoopbackOpener` is the one routing decision; the workspace screen passes it to the workspace-level `AssistantFileLinkResolverProvider`, chat passes it per message, and the draft tab, subagent panel and ports panel now pass the pane's `openUrlInBrowserTab`.

```bash
npm test --workspace=@getpaseo/app -- src/utils/workspace-url-open-action.test.ts --bail=1
grep -q "onOpenLocalhostUrl={openWorkspaceLoopbackUrl}" packages/app/src/screens/workspace/workspace-screen.tsx
grep -q "useWorkspaceLoopbackOpener" packages/app/src/agent-stream/view.tsx
```

## browser-workspace-services

**paseo.json services open in the Browser at their localhost route**

The scripts menu and ports panel open a service in the Browser at `http://localhost:<port>/` (`resolveServiceBrowserUrl`), not at its generated `*.localhost` hostname, so it shares one origin with hand-typed and agent-opened localhost tabs. A selected public route stays public. `openServiceUrl` takes the in-app URL separately so external opens keep the selected route; the scripts menus reach it through `openService` in `use-workspace-script-actions.ts`. The Browser toolbar's services menu and URL-bar chip are fork modules, mounted by the Electron, Android and web panes and the server browser's viewer alike.

```bash
npm test --workspace=@getpaseo/app -- src/utils/workspace-script-links.test.ts --bail=1
grep -q "inAppUrl: resolveServiceBrowserUrl" packages/app/src/screens/workspace/scripts/use-workspace-script-actions.ts
grep -q "inAppUrl" packages/app/src/utils/open-service-url.ts
grep -q "<BrowserServicesMenu" packages/app/src/desktop/browser/pane/index.electron.tsx
grep -q "<BrowserServicesMenu" packages/app/src/desktop/browser/pane/index.android.tsx
grep -q "<BrowserServicesMenu" packages/app/src/desktop/browser/pane/web-toolbar.tsx
grep -q "<BrowserServicesMenu" packages/app/src/server-browser/panel.tsx
```

## service-main-preview

**paseo.json marks one service as the workspace's main preview**

`"preview": true` on a `"type": "service"` script makes it the main preview. `getScriptConfigs` keeps only a literal `true` on a service, first in file order, and the projection sends `preview: true` on that one payload (an optional wire field: older daemons omit it, which reads as no preview, so the app needs no capability gate). The app opens it from the header scripts button's Open preview half, the compact header menu's Open preview row and the top of the Browser's services menu, starting it first when it is stopped. Start-then-open lives in `packages/app/src/workspace-services/` so other viewers reuse it.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/script-status-projection.test.ts -t "main preview" --bail=1
npm test --workspace=@getpaseo/app -- src/workspace-services/workspace-services.test.ts --bail=1
grep -q "preview: z.boolean().optional()" packages/protocol/src/messages.ts
grep -q "<PreviewSegment" packages/app/src/screens/workspace/scripts/workspace-scripts-button.tsx
grep -q "scriptsMenu.previewItem" packages/app/src/screens/workspace/workspace-header-menu.tsx
```

## browser-open-on-this-computer

**forward a Browser tab's ports to the desktop machine and open it in the system browser**

Electron main binds the tab's ports (the page port, every loopback port its traffic used, and user-added ones) on this machine's loopback at the same numbers and relays each connection through the existing renderer TCP tunnel. `main.ts` installs the traffic observer when a guest registers, stops a tab's forwards when it unregisters, and adds the `port-forward:*` IPC; `preload.ts` and `host.ts` expose it. See [Open on this computer](browser-localhost-routing.md#open-on-this-computer).

```bash
npx vitest run packages/desktop/src/features/browser-port-forward.test.ts packages/desktop/src/features/browser-loopback-traffic.test.ts --bail=1
npm test --workspace=@getpaseo/app -- src/desktop/browser/pane/port-forward-menu.test.ts --bail=1
grep -q "paseo:browser:port-forward:start" packages/desktop/src/main.ts
grep -q "startPortForward" packages/desktop/src/preload.ts
```

## server-browser-open-on-this-computer

**a server browser tab forwards its host ports to the desktop machine, as Browser tabs do**

The daemon records the loopback ports each server tab's page uses from CDP `Network` events (`server-browser/loopback-ports.ts`, `server-browser-tab.ts` turns the domain on with no body buffers) and answers `browser.server.tab.loopback_ports`. Official files only wire it: `messages.ts` adds `features.serverBrowserLoopbackPorts`, `websocket-server.ts` advertises the feature, `operation-permissions.ts` maps the RPC to `workspace.read`, and `daemon-client.ts` adds `serverBrowserLoopbackPorts`. On the desktop, `port-forward-menu.tsx` takes the forward controller from `port-forward/` and an optional route; `main.ts` keeps the route a renderer gives for a tab with no webview, adds `port-forward:stop-all`, and stops a window's forwards when it closes; `preload.ts` and `host.ts` expose it. `use-server-browser-sync.ts` stops a tab's forwards when the host's tab list drops it or marks it `suspended` (the optional tab field the suspend change adds, carried in the fork-owned `server-browser/rpc-schemas.ts`). See [Open on this computer](browser-localhost-routing.md#open-on-this-computer).

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/server-browser/loopback-ports.test.ts --bail=1
npx vitest run packages/desktop/src/features/browser-port-forward.test.ts -t "no webview" --bail=1
npm test --workspace=@getpaseo/app -- src/port-forward/server-tab-forwards.test.ts --bail=1
grep -q "serverBrowserLoopbackPorts: z.boolean().optional()" packages/protocol/src/messages.ts
grep -q '"browser.server.tab.loopback_ports.request": "workspace.read"' packages/server/src/server/authorization/operation-permissions.ts
grep -q "paseo:browser:port-forward:stop-all" packages/desktop/src/main.ts
grep -q "stopForwardsOfEndedServerTabs(serverId, tabs)" packages/app/src/server-browser/use-server-browser-sync.ts
```

The page-traffic recording against a real Chromium is local-only: `npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/server-browser/server-browser-host.local.e2e.test.ts -t "loopback ports"`.

## server-browser-open-on-this-phone

**Android forwards a server tab's or Browser tab's host ports to the phone, kept alive by a foreground service**

The Android Browser pane (`pane/index.android.tsx`) renders the same `port-forward-menu.tsx`, with the ports its page's traffic used (`mobile-browser-loopback-traffic.ts`, fed by `mobile-browser-tunnel-controller.tsx` from each proxied request's `Origin`/`Referer`), and `port-forward/browser-tab-forwards.ts` stops a tab's forwards when it closes or leaves localhost. The menu takes `onForwardsStarted` from its caller, so a Browser tab never lands in the server-tab registry, whose next tab-list sync would stop it. A host reached on the phone's loopback opens the URL with no forward (`port-forward/host-on-this-device.ts`). The Android port-forward controller (`port-forward/controller.android.ts`, logic in `port-forward/mobile-port-forwards.ts`) binds listeners through the fork's `paseo-browser-proxy` module (`PortForwardListeners.kt`) and holds `PortForwardService.kt`, a `specialUse` foreground service, while any forward is open; the module's manifest adds the service and the `FOREGROUND_SERVICE`, `FOREGROUND_SERVICE_SPECIAL_USE` and `POST_NOTIFICATIONS` permissions, and its `build.gradle` depends on `react-android` for the headless task that keeps JS timers running. `android-browser-native.yml` also runs on `controller.android.ts`. See [On a phone](browser-localhost-routing.md#on-a-phone).

```bash
npm test --workspace=@getpaseo/app -- src/port-forward/mobile-port-forwards.test.ts --bail=1
npm test --workspace=@getpaseo/app -- src/port-forward/browser-tab-forwards.test.ts src/port-forward/host-on-this-device.test.ts src/desktop/browser/mobile-browser-loopback-traffic.test.ts src/desktop/browser/pane/port-forward-menu.wiring.test.tsx --bail=1
grep -q "BrowserPortForwardMenu" packages/app/src/desktop/browser/pane/index.android.tsx
grep -q "recordMobileBrowserLoopbackRequest" packages/app/src/desktop/browser/mobile-browser-tunnel-controller.tsx
grep -q "FOREGROUND_SERVICE_SPECIAL_USE" packages/app/modules/paseo-browser-proxy/android/src/main/AndroidManifest.xml
grep -q "PortForwardService" packages/app/modules/paseo-browser-proxy/android/src/main/AndroidManifest.xml
grep -q "PaseoPortForwardKeepAlive" packages/app/src/port-forward/controller.android.ts
grep -q "src/port-forward/controller.android.ts" .github/workflows/android-browser-native.yml
```

## server-browser-open-public-url

**a server tab opens at the host's public URL where nothing can forward its ports**

`port-forward/public-page-url.ts` picks the page's own URL off loopback, the host's browser preview template, then a running service's public alias; `server-browser/open-in-browser-button.tsx` opens it on iOS and the web build, and `port-forward-menu.tsx` offers it as the forward menu's last row. App-only: no protocol change, since both URLs already reach the app on `server_info` and the workspace scripts. See [Public URLs](browser-localhost-routing.md#public-urls).

```bash
npm test --workspace=@getpaseo/app -- src/port-forward/public-page-url.test.ts --bail=1
grep -q "ServerBrowserOpenInBrowserButton" packages/app/src/server-browser/panel.tsx
grep -q "browser-port-forward-public-url" packages/app/src/desktop/browser/pane/port-forward-menu.tsx
```

## server-browser-viewer-parity

**server tabs retry failed loads, report crashes, take the desktop Browser's keys and copy selections to the viewer**

Fork modules hold the behaviour: `server-browser-tab.ts` reports `crashed`, fails a crashed page's commands fast and maps a Mac viewer's Cmd editing keys to Ctrl on other hosts; `server-browser/use-load-failure-retry.ts`, `viewer-shortcuts.ts`, `use-copy-selection.ts`, `new-tab.ts` and `clear-data.ts` hold the app side. Official files only wire it: `messages.ts` adds `features.serverBrowserClipboard`, `websocket-server.ts` advertises it, `operation-permissions.ts` maps `browser.server.tab.selection` to `workspace.write` (a page's text, like its frames), `daemon-client.ts` adds `serverBrowserSelection`, and the launcher (`workspace-tabs/launcher/index.tsx`, `internal/catalog.ts`, `new-tab.ts`) and `workspace-screen.tsx` add the Server browser entry. Cmd/Ctrl+R on a focused server tab reloads that tab, not the app: the pane reports its focus (`preload.ts`, `main.ts`, the fork module `features/server-browser-focus.ts`), and `menu.ts`'s Reload and Force Reload send the reload to it before looking for a Browser webview. See [Server browser](server-browser.md).

```bash
npx vitest run packages/desktop/src/features/menu.test.ts -t "focused server browser tab" --bail=1
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/server-browser/editing-modifiers.test.ts --bail=1
npm test --workspace=@getpaseo/app -- src/server-browser/use-load-failure-retry.test.ts src/server-browser/viewer-shortcuts.test.ts src/server-browser/new-tab.test.ts src/server-browser/clear-data.test.ts src/workspace-tabs/launcher/internal/catalog.test.ts --bail=1
grep -q "serverBrowserClipboard: z.boolean().optional()" packages/protocol/src/messages.ts
grep -q '"browser.server.tab.selection.request": "workspace.write"' packages/server/src/server/authorization/operation-permissions.ts
grep -q 'selection.kind === "serverBrowser"' packages/app/src/screens/workspace/workspace-screen.tsx
```

The crash, Cmd key and selection behaviour against a real Chromium is local-only: `npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/server-browser/server-browser-host.local.e2e.test.ts -t "crashed|Mac viewer|selection for a viewer"`.

## code-server-tab

**register Code Server as a workspace tab kind**

panel-manifest and register-panels keep the codeServer tab so a workspace can open host-advertised VS Code in-pane

The tab, and the web Browser tab, read `urlOpeners` and `browserPreview` from the session's server info, so `toDaemonServerInfo` in `stores/session-store.ts` must copy both from the handshake. The fork once kept them in a separate `utils/server-info.ts` that no caller imported, so the launcher never offered either tab on web; v0.14.900 release QA found it. That file is gone and its test moved to `stores/server-info.test.ts`.

```bash
npx vitest run packages/app/src/panels/panel-manifest.test.ts packages/app/src/workspace-tabs/launcher/internal/catalog.test.ts --bail=1
npm test --workspace=@getpaseo/app -- src/stores/server-info.test.ts --bail=1
```

## server-browser

**an experimental daemon-run headless Chromium that agents drive and every client watches**

Fork modules hold the feature (`packages/server/src/server/server-browser/`: one browser per daemon from the chosen engine (`engines.ts`: Headless (light) with a browser context per workspace whose cookies and localStorage the daemon saves itself, Managed Chrome in Window or Headless mode, each with its own persistent profile, or an Existing browser the daemon only attaches to); `packages/protocol/src/server-browser/`, `packages/app/src/server-browser/`); official files only wire it in. Protocol: `messages.ts` spreads the `browser.server.*` schemas into the session unions, adds `features.serverBrowser` and the `serverBrowser` daemon config, and `binary-frames/demux.ts` decodes the Frame/FrameAck opcodes. Server: `bootstrap.ts` builds the broker through `createServerBrowser` (a `BrowserToolsBroker` subclass whose router opens each new tab where the agent's `target` or the host's new-tab default (`serverBrowser.newTabTarget`, independent of the engine and the switch) says, and tags each tab with its `location`), passes it the workspace registry's name for the Existing browser's window title mark (`window-title.ts`; page scripts can read the mark, chosen over a marker tab, which takes the owner's focus on every new tab, and over no mark, see [Server browser](server-browser.md)), and stops it on shutdown; `session.ts` dispatches the RPCs and the ack frame; `websocket-server.ts` advertises the feature; `config.ts`, `persisted-config.ts` and `daemon-config-store.ts` carry the switch; `operation-permissions.ts` maps every RPC. Client: `daemon-client.ts` routes frames by stream id. App: the `server_browser` tab kind (`model.ts`, `identity.ts`, `panel-manifest.ts`, `register-panels.ts`, `workspace-tab-menu.ts`), `workspace-screen.tsx` sends workspace URL opens to it, keeps its tabs in sync and closes a server tab on the daemon when its workspace tab closes (`close-tab.ts`), and the Browser tools card renders the engine choice (Off, Existing browser, Managed Chrome, Headless (light)), or the old switch for a host without `serverBrowserEngines`. Annotate element on a server tab adds `features.serverBrowserAnnotate` in `messages.ts` and `websocket-server.ts`, the `browser.server.tab.annotate.*` RPCs in `operation-permissions.ts`, and `serverBrowserAnnotate` in `daemon-client.ts`; the picker is the fork module `element-picker.ts`, which runs the browser preview's `selector-script.ts` unchanged. Choosing where a tab opens adds the optional `target` to `BrowserToolsExecuteInput` in `browser-tools/broker.ts`, `target` and its description to `browser_new_tab` and `location=` to the tab summaries in `browser-tools/tools.ts`, the optional `location` result field in `browser-automation/rpc-schemas.ts`, `serverBrowser.newTabTarget` in `messages.ts`, `persisted-config.ts` and `daemon-config-store.ts`, and `features.serverBrowserTabTarget` in `messages.ts` and `websocket-server.ts`. A tab list that a reconnected app's lingering connection would fail adds the optional `appId` to `BrowserHostClient` in `browser-tools/broker.ts`, whose `list_tabs` fan-out takes each app's first answer, `session.ts` registering each browser host with its client id, and the optional `incomplete` note on the `list_tabs` result in `browser-automation/rpc-schemas.ts`, which `browser-tools/tools.ts` prints; upstream's fan-out fails the whole list when any connection fails. Typing into the viewer keeps the shortcuts a text field keeps: `keyboard/focus-scope.ts` resolves the server browser surface to the `editable` scope. The viewer's controls (Stop, the load-failure card, Screenshot element, the console panel, popups as tabs, page dialogs, uploads) add `features.serverBrowserViewerControls` in `messages.ts` and `websocket-server.ts`, the navigate action `stop`, `serverBrowserLogs`, `serverBrowserAnswerDialog` and `serverBrowserAnswerFileChooser` in `daemon-client.ts`, and `browser.server.tab.logs`, `browser.server.tab.dialog.answer` and `browser.server.tab.file_chooser.answer` in `operation-permissions.ts`. See [Server browser](server-browser.md).

Video (`features.serverBrowserVideo`) touches official files too: `messages.ts` declares the feature flag, `websocket-server.ts` reports it, `demux.ts` routes the `0x42` and `0x43` server browser frames, `daemon-client.ts` hands video chunks to the viewer (and sends keyframe requests), and the server's `build:lib` copies `tab-video-extension/` into `dist`, where Managed Chrome loads it from.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/server-browser/router.test.ts packages/server/src/server/server-browser/screencast-hub.test.ts packages/server/src/server/server-browser/engine-sync.test.ts packages/server/src/server/server-browser/chromium-executable.test.ts packages/server/src/server/server-browser/config.test.ts packages/server/src/server/server-browser/server-browser-host.test.ts packages/server/src/server/server-browser/engines.test.ts packages/server/src/server/server-browser/element-picker.test.ts packages/server/src/server/server-browser/window-title.test.ts packages/server/src/server/server-browser/file-uploads.test.ts packages/server/src/server/server-browser/video-hub.test.ts packages/server/src/server/server-browser/video-plan.test.ts packages/server/src/server/server-browser/tab-video-stream.test.ts --bail=1
npm test --workspace=@getpaseo/app -- src/server-browser/input.test.ts src/server-browser/engine-mode.test.ts src/server-browser/device-size.test.ts src/server-browser/h264-annexb.test.ts src/server-browser/video-session.test.ts src/server-browser/use-screencast.test.tsx --bail=1
grep -q "SERVER_BROWSER_INBOUND_SCHEMAS" packages/protocol/src/messages.ts
grep -q 'kind: "server_browser"' packages/protocol/src/binary-frames/demux.ts
grep -q "createServerBrowser" packages/server/src/server/bootstrap.ts
grep -q "await stopServerBrowser()" packages/server/src/server/bootstrap.ts
grep -q "resolveWorkspaceName: async (workspaceId)" packages/server/src/server/bootstrap.ts
grep -q "requireServerBrowserSession().handle" packages/server/src/server/session.ts
grep -q 'binaryFrame.kind === "server_browser"' packages/server/src/server/session.ts
grep -q "serverBrowser: serverBrowserOf" packages/server/src/server/websocket-server.ts
grep -q "serverBrowserEngines: serverBrowserOf" packages/server/src/server/websocket-server.ts
grep -q "engine: z.string().optional()" packages/protocol/src/messages.ts
grep -q '"browser.server.input.request"' packages/server/src/server/authorization/operation-permissions.ts
grep -q '"browser.server.tab.annotate.start.request"' packages/server/src/server/authorization/operation-permissions.ts
grep -q "serverBrowserAnnotate: z.boolean().optional()" packages/protocol/src/messages.ts
grep -q "serverBrowserAnnotate: serverBrowserOf" packages/server/src/server/websocket-server.ts
grep -q "async serverBrowserAnnotate(" packages/client/src/daemon-client-core.ts
grep -q "observeServerBrowserScreencast" packages/client/src/daemon-client-core.ts
grep -q "serverBrowserPanelRegistration" packages/app/src/panels/register-panels.ts
grep -q "server_browser: {" packages/app/src/panels/panel-manifest.ts
grep -q 'case "server_browser"' packages/app/src/workspace-tabs/identity.ts
grep -q "openInServerBrowser(url)" packages/app/src/screens/workspace/workspace-screen.tsx
grep -q "useServerBrowserSync(normalizedServerId)" packages/app/src/screens/workspace/workspace-screen.tsx
grep -q "closeServerBrowserTab(serverId, target.browserId)" packages/app/src/workspace-tabs/close/internal/command.ts
grep -q "data-testid='server-browser-surface'" packages/app/src/keyboard/focus-scope.ts
grep -q "<ServerBrowserSettingsRow" packages/app/src/screens/settings/host-page.tsx
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/browser-tools/tools.test.ts --bail=1 -t "target"
grep -q "target?: BrowserAutomationTabLocation" packages/server/src/server/browser-tools/broker.ts
grep -q "location: z.string().optional()" packages/protocol/src/browser-automation/rpc-schemas.ts
grep -q "newTabTarget: z.string().optional()" packages/protocol/src/messages.ts
grep -q "newTabTarget: z.string().optional()" packages/server/src/server/persisted-config.ts
grep -q "newTabTarget?: string" packages/server/src/server/daemon-config-store.ts
grep -q "serverBrowserTabTarget: z.boolean().optional()" packages/protocol/src/messages.ts
grep -q "appId: this.clientId" packages/server/src/server/session.ts
grep -q "this.listAppTabs(appHosts, params)" packages/server/src/server/browser-tools/broker.ts
grep -q "incomplete: z.string().optional()" packages/protocol/src/browser-automation/rpc-schemas.ts
grep -q "serverBrowserViewerControls: z.boolean().optional()" packages/protocol/src/messages.ts
grep -q "serverBrowserViewerControls: serverBrowserOf" packages/server/src/server/websocket-server.ts
grep -q "serverBrowserTabTarget: serverBrowserOf" packages/server/src/server/websocket-server.ts
grep -q "serverBrowserVideo: z.boolean().optional()" packages/protocol/src/messages.ts
grep -q "serverBrowserVideo: serverBrowserOf" packages/server/src/server/websocket-server.ts
grep -q "case ServerBrowserOpcode.VideoKeyframeRequest:" packages/protocol/src/binary-frames/demux.ts
grep -q "serverBrowserVideoListeners" packages/client/src/daemon-client-core.ts
grep -q "encodeServerBrowserVideoKeyframeRequest" packages/client/src/daemon-client-core.ts
grep -q "src/server/server-browser/tab-video-extension" packages/server/package.json
npx vitest run packages/protocol/src/binary-frames/server-browser.test.ts --bail=1
npm test --workspace=@getpaseo/app -- src/server-browser/engine-mode.test.ts src/server-browser/use-server-browser-opener.test.ts --bail=1
```

## guest-webview-focus

**guest webview and Electron OS focus count as in-app**

getIsAppActivelyVisible treats focused WEBVIEW/IFRAME and BrowserWindow.isFocused as looking at Paseo so Code Server does not yank chat

```bash
npx vitest run packages/app/src/utils/app-visibility.test.ts --bail=1 -t guest
```

## codex-quota-reset

**Settings can reset Codex credits**

The Codex usage card resets credits through `provider.usage.reset_quota` (daemon.manage), served by UsageSession from the Codex OAuth reset-credits endpoint with one token refresh; the card force-refreshes afterwards so a pre-reset in-flight list is not shown as current usage

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/session/usage/codex-quota-reset.test.ts packages/server/src/server/session/usage/usage-session.test.ts --bail=1
```

## metadata-endpoint-persist

**persist metadata custom endpoint without writing empty default**

persisted-config keeps metadataGeneration.customEndpoint; daemon-config-store must not persist the default-empty object or a sync/restart wipes a configured URL

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/persisted-config.test.ts packages/server/src/server/daemon-config-store.test.ts --bail=1
```

## history-search

**Search archived agents across workspaces**

History URLs follow the official redirect. Command Center’s Archived tab searches across workspaces and can restrict results to one project on one host. An empty query without a filter keeps the official workspace view.

```bash
npm test --workspace=@getpaseo/app -- src/archived-agents/internal/source.test.ts --bail=1
```

## schedules-search

**Schedules list is searchable**

schedules-screen keeps a free-text filter so a long-lived host remains scannable

```bash
npx vitest run packages/app/src/utils/schedule-list-search.test.ts --bail=1
```

## sidebar-backlog

**global Backlog row in the left sidebar**

a fork-owned Backlog row with add-task sits alongside the preference-driven nav rows in left-sidebar; buildBacklogRoute stays the /backlog deep link. It lives outside the sidebar-nav model on purpose: the model's exact-list tests and the nav-settings e2e pin the four upstream builtins

```bash
grep -q 'if (!hasNavRows) return <SidebarBacklogRow' packages/app/src/components/left-sidebar.tsx
npx vitest run packages/app/src/utils/host-routes.test.ts --bail=1 -t buildBacklogRoute
```

## host-badge-glyph

**host badges can omit the server glyph**

selectHostBadges copies showIcon onto each badge so hiding identity icons is label-only, not a missing badge

```bash
npx vitest run packages/app/src/hosts/appearance.show-icon.test.ts --bail=1
```

## workspaces-group-mode

**Workspaces header keeps inline Project|Status grouping**

left-sidebar Workspaces header mounts SidebarGroupModeControl and hides it below 300px; Group by stays in the gear menu

```bash
npx vitest run packages/app/src/components/sidebar/sidebar-group-mode-policy.test.ts --bail=1
```

## pinned-workspace-tabs

**workspace tab strip can pin Browser and Code Server**

new-tab menu and desktop tabs row import workspace-pins so pinned targets stay one tap on the strip

```bash
npx vitest run packages/app/src/workspace-pins/target.test.ts --bail=1
```

## claude-200k-1m-rows

**Opus 5, Fable 5.1, and Fable 5 expose both 200K and 1M picker rows**

claude model-manifest keeps dual context-window rows so a 200K pick is explicit and does not silently become 1M. v0.7.2 added Fable 5.1 as a silent 1M row; the CLI catalog fixture must list the dual rows, not upstream's alias-hidden shape. The split covers those three models only: models upstream ships as one 1M row (Opus 5.5, Mythos 5.1 and 5.2, Fable 5.2 from v0.15.4) gain no 200K row until a user asks for one. Opus 5.5's second row, `claude-opus-5-5[1m]`, is the harness variant from #101, not a 200K split.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/providers/claude/models.test.ts --bail=1 -t "defines context window sizes"
rg -q 'claude-fable-5-1\[1m\]' packages/cli/tests/15-provider.test.ts
```

## interaction-lock

**sidebar and agent list honor interaction lock**

Locking the screen blocks composer actions and navigation to agents and workspaces. Command Center uses the same navigation guards as the sidebar.

```bash
npx vitest run packages/app/src/interaction-lock/policy.test.ts --bail=1
```

## custom-model-picker

**provider diagnostic sheet can add and edit custom models**

model-browser and provider-diagnostic-sheet keep add/edit custom model plus models.dev lookup; overwrite env patch does not protect this UI

```bash
npx vitest run packages/protocol/src/messages.metadata-custom-endpoint.test.ts --bail=1
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/models-dev/catalog.test.ts --bail=1
```

## mermaid-error-caption

**failed mermaid renders an error caption instead of a blank fence**

host.web/native and render-model keep errorMessage so a rejected diagram explains why; neutralize patch does not cover host UI

```bash
npx vitest run packages/app/src/components/markdown/fence/mermaid/render-model.test.ts --bail=1
```

## composer-draft-sync

**composer draft hydrates from host ui_state**

A draft in the composer shows on every device the user opens, and the newest edit wins. `ui-state/host-draft-sync.ts` holds the rules and `ui-state/composer-host-sync.ts` connects them to the draft store:

- **A device writes only after it has read the host, and only when its draft differs from the version it last agreed on with the host.** Opening the app writes nothing. The sync subscribes to the draft store, so typing, quotes, plugin text and sending all reach the host without a call at each site.
- **A draft with no unsent edit takes the host's version without comparing times.** Times decide only between an unsent edit here and an unseen edit elsewhere. Both are sent as an age (`ageMs`), and the daemon stamps them in its own time, so a phone whose clock is ahead no longer wins with older text. `baseUpdatedAt` names the version an edit was made on, so network delay cannot make a newer edit look older.
- **A clear is an edit like any other.** The daemon keeps a mark for 30 days (`lifecycle: "abandoned"`), so a clear older than the text loses, and a device that was offline cannot bring back a draft that was sent since.
- **Attachments follow when another device can send them:** quotes, uploaded files, workspace files, issues, pull requests, and plugin resources, up to 64,000 characters each. Images stay on the device that holds their bytes, and a sync never removes them. Until v0.22.905 every attachment stayed on its device. That was the small first step while only text was synced, but a draft with nothing but an image then saved empty text.
- **Page elements, pull request context and chat history belong to a workspace, not a chat,** so they are saved under their own key, `workspace-attachments:workspace=<id>`. An element travels without its picture. `use-working-diff.ts` publishes the review through `setReviewAttachment`, which leaves the rest of the scope alone; official's version replaced the whole list and dropped picked elements whenever a review comment changed.
- **When two devices edited without seeing each other, the older draft is offered back** in a toast ("Use the other version").

A daemon or app from before v0.22.905 still works: without `ageMs` the app compares timestamps as before, and the daemon takes an edit without an age as made now. Text saved without an `attachments` field comes from an older app, so it leaves attachments here alone, and its empty text does not empty this composer.

The first time an app session meets a draft the host does not know, it keeps the draft but does not upload it until the user edits it, because the draft may have been sent from another device before the daemon kept marks.

Remote text reaches the input through the store's replacement request, and it never replaces text the user typed. If the user types while the host answers, that text is the newest edit. If the user types after hydration published its replacement but before the input applied it, every `editText` until the input applies it swaps the pending replacement's text for the typed text under a fresh key (an applied replacement is never touched, so typing stays off React state). Without that guard, a test that filled the composer right after opening an agent saw it emptied before Enter or Send: `agent-message-submission` "uses untracked optimistic rows for an old host" and `context-window-meter` "context details support keyboard entry" failed attempt 1 this way on CI. `setAttachments` ignores a list that did not change, because composers set attachments as they open and that must not count as an edit. Links in text that arrived with its attachments are not attached again (`receivedText` in `forge-auto-attach.ts`), or a pull request removed on one device would come back from the other.

Live updates need two things official's owned-subscription model does not give a fork push for free. The daemon delivers an unsolicited message to a modern client only as a subscribed session event, so the fork's pushes (`ui_state.updated`, workspace todos, background tasks and their output, provider heartbeats) are listed once in `FORK_SESSION_EVENTS` in protocol `messages.ts`. The event subscription schema, `sessionEventCategory` in `server/session.ts` and the app's subscription in `runtime/fork-session-events.ts` all read that list; add a new fork push there or no current client receives it. A push that arrives after `forkSessionEvents` shipped needs its own flag and its own subscription instead (`schedules.changed`, see `schedule-list-live-updates`): a daemon with `forkSessionEvents` but without the new name would reject the whole fork subscription. The app subscribes when `server_info.features.forkSessionEvents` is set: a daemon without the flag would reject the whole subscription over an unknown event name. Without this, every fork push was dropped at the socket since the v0.8 sync. And since official isolated typing, the input owns its text, so `applyHostDraft` in the draft store also raises a replacement request; a store write alone never reaches the screen.

Saved drafts outlive the browser, and in e2e the worker daemon outlives each test's browser context. Official specs assume a fresh context means an empty composer, so the e2e fixture `hostDraftIsolation` (`packages/app/e2e/support/helpers/host-drafts.ts`) clears every saved composer and review draft on the worker daemon before each test. Without it, a test inherits the draft the previous test left under the global composer's fixed key `new-workspace`, and the host's answer can land between `Locator.fill`'s select-all and its text insert: the restored draft fills the empty composer, the caret moves to its end, and the insert appends. `new-workspace-composer-draft` "keeps the draft when the host changes" failed attempt 1 on CI this way, with its draft twice, after "keeps the draft when the project changes" saved the same text. A user hits the same append only if a saved draft arrives in the moment before their paste, because the composer stays editable while the host answers (the first guard above).

The host save runs 300 ms after the last edit. `composer-whitespace` "a caret inside an unpublished edit survives a breakpoint remount" waits for the host to hold the filled text (`expectSavedHostComposerText` in `host-drafts.ts`) before it pauses `page.clock`, so the save does not run on the frozen clock.

Review drafts have a simpler sync of their own (`ui-state/review-host-sync.ts`). Every path that removes comments locally must also write the host copy: the review surface hydrates from the host when it mounts, so a comment removed only locally comes back. v0.14.0's Send feedback clears sent comments through `clearSentReviewDraftComments`, so `review/feedback/use-feedback.ts` calls `syncReviewDraftToHost` after it; without that, official's `composer-diff-stat` spec sees the review pill return after a layout switch.

```bash
npx vitest run packages/app/src/composer/draft/input-draft.test.ts packages/app/src/ui-state/host-draft-sync.test.ts packages/app/src/ui-state/composer-host-sync.test.ts packages/protocol/src/ui-state/schemas.test.ts --bail=1
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/ui-state/store.test.ts packages/server/src/server/ui-state/session.test.ts --bail=1
npm test --workspace=@getpaseo/app -- src/composer/draft/input-draft.live.test.tsx --bail=1 -t "does not write to the host when a composer opens"
npm test --workspace=@getpaseo/app -- src/composer/forge-auto-attach.test.tsx --bail=1 -t "arrived from another device"
grep -q 'setReviewAttachment({ scopeKey, attachment })' packages/app/src/git/use-working-diff.ts
grep -q 'useWorkspaceAttachmentsHostSync(serverId, attachmentScopeKeys)' packages/app/src/composer/index.tsx
npm test --workspace=@getpaseo/app -- src/composer/draft/input-draft.live.test.tsx -t "before the input applied the answer" --bail=1
grep -q 'syncReviewDraftToHost(reviewDraftKey)' packages/app/src/review/feedback/use-feedback.ts
npm test --workspace=@getpaseo/app -- src/composer/draft/input-draft.live.test.tsx --bail=1 -t "mirrors typed and replaced text to the host"
npm test --workspace=@getpaseo/app -- src/composer/draft/input-draft.live.test.tsx --bail=1 -t "keeps text typed while the host answers"
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/ui-state/fork-session-events.e2e.test.ts --bail=1
grep -q 'await clearSavedHostDrafts(e2eWorkerClient)' packages/app/e2e/support/fixtures.ts
grep -q 'await expectSavedHostComposerText(e2eWorkerClient, agent.agentId, "Short draft")' packages/app/e2e/browser/composer-whitespace.spec.ts
```

## mobile-push-diagnostics

**settings expose mobile push diagnostics**

settings-screen keeps MobileNotificationsSection so fork APKs can see why Expo push is silent

```bash
npx vitest run packages/app/src/data/push-router.test.ts --bail=1
```

## cliproxy-model-windows

**CLIProxy discovered models persist additionalModels limits**

provider-snapshot-manager persistClaudeAdditionalModelLimits keeps CPA-discovered windows across daemon restarts

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/provider-snapshot-manager.test.ts packages/server/src/server/agent/providers/claude/cliproxy-models.test.ts --bail=1
```

## steer-official-only

**Drop fork steer dual-path**

dispatch uses official steerActiveTurn only; fork session.steer / steerAgent / composer steer flag / unmounted Queue-steer copy are gone; COMPAT wire steer boolean and supportsSteer stay

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/provider-registry-wrap.test.ts --bail=1
npx vitest run packages/protocol/src/messages.steer.test.ts packages/protocol/src/messages.active-turn-behavior.test.ts --bail=1
npm test --workspace=@getpaseo/app -- src/composer/actions.test.ts --bail=1
npm run test:unit --workspace=@getpaseo/server -- src/server/agent/providers/omp/agent.test.ts --bail=1
```

The omp suite runs through the server workspace on purpose: root `npx vitest` applies the 5s default timeout, and the prompt-rejection tests wait out the 5s no-turn settle window. The server config gives them 30s.

## composer-alternate-send-button

**the composer shows the alternate send action as a button beside Send**

While a turn runs and the draft has content, a ghost button sits between Schedule and Send for the action that is not the default: "Queue for after this turn" (ListEnd icon) when the default steers or interrupts, "Send now" (Zap icon) when the default queues. Official only offers the alternate through Mod+Enter and a long-press on Send, and the long-press is announced only as an accessibility hint, so users with steer as the default never found the queue. The button hides when the agent is idle (queue and send are the same then) and when the draft is empty (Stop owns the slot). Its desktop tooltip names the shortcut. With the "Mod+Enter sends" setting, official had no alternate shortcut at all; the fork maps Mod+Shift+Enter to it, while Mod+Shift+Enter stays a no-op on an idle agent. The long-press on Send is unchanged. Schedule and the alternate button share the voice button's 28px circle (`toolbarIconButton`); Schedule's style names were never defined, so it rendered as a 16px tap target beside Send.

```bash
npm test --workspace=@getpaseo/app -- src/composer/input/state.test.ts src/composer/input/labels.test.ts --bail=1
grep -q 'testID="composer-alternate-send-button"' packages/app/src/composer/input/input.tsx
grep -q 'queues a draft with the button beside Send' packages/app/e2e/browser/agent-message-submission.spec.ts
```

## older-page-reserves-head-ids

**an older timeline page never reuses an id the live head holds**

A reply split by tool calls keeps one message id across its segments. When the loaded window starts after the first segment, the segment streaming in the head takes the bare id; official then hydrated the older page that brings in the first segment with only the tail's ids reserved, so both rows got the same id and React warned "Encountered two children with the same key" on every render of a long turn after a reload. `applyAcceptedTimelinePage` reserves the head's ids as well.

```bash
npm test --workspace=@getpaseo/app -- src/timeline/session-stream-reducers.test.ts -t "names an older segment of the live reply" --bail=1
```

## app-settings-cross-document

**app settings follow a change made in another document without a reload**

App settings load from storage once and are then served from the query cache (`staleTime: Infinity`). A change made in a second tab, or on a full-load Settings page the user went Back past, stayed invisible until a reload, so the composer kept the old Default send. On web, `syncAppSettingsAcrossDocuments` re-reads the settings on a `storage` event for the settings key and on a `pageshow` restored from the back-forward cache.

```bash
npm test --workspace=@getpaseo/app -- src/hooks/use-settings/cross-document.test.ts --bail=1
grep -q "syncAppSettingsAcrossDocuments" packages/app/src/hooks/use-settings/index.ts
```

## workspace-mark-unread

**Workspaces can be marked as unread**

workspace menu exposes Mark as unread when a workspace is done; daemon marks the newest finished root agent with attention to surface in attention group (one per workspace; opening the workspace reveals that agent, which clears it). Batch requests fan out per workspace with per-workspace results; the response keeps markedAgentId for pre-batch clients and adds markedAgentIds and results. Upstream's owned-subscriptions e2e was written before those fields, so it asserts the payload with objectContaining

```bash
npx vitest run packages/protocol/src/messages.workspaces.test.ts packages/client/src/daemon-client.test.ts --bail=1
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/session.workspaces.test.ts --bail=1
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/owned-subscriptions.e2e.test.ts -t "mark unread replies remain source-owned" --bail=1
```

## fork-rpc-permissions

**fork RPCs are in the v0.7.0 semantic permission map**

owner authority covers workspace.mark_unread, workspace.todos, native_fork, background_tasks, heartbeats, ui_state, tasks, and the other fork session operations; a missing map entry is a silent deny

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/authorization/index.test.ts --bail=1 -t "owner authority"
```

## workspace-todo-sidebar

**per-workspace todo list in explorer sidebar, left sidebar, and composer**

workspace-scoped todo checklist with Apple Notes style UI, Explorer sidebar tab, left sidebar progress indicator, and composer pill. Default Explorer focus stays Changes so Cmd+E matches official; the extra Todo tab would otherwise become the last-tab default. The Todo tab is persistent utility chrome: bulk close-others spares it (`handleCloseOtherTabsInPane` filters `target.kind !== "todo"`, `packages/app/src/screens/workspace/workspace-screen.tsx`), so the Explorer bulk-close count matches official's two-tab default; its own Close entry still dismisses it.

v0.7.0 plugin navigation imports expo-router from the registry. Root `npx vitest` does not apply the app vitest config (JSX transform, `__DEV__`, expo-router mock), so run these through the app workspace.

```bash
npm test --workspace=@getpaseo/app -- src/todos/workspace-todo-store.test.ts src/todos/workspace-todo-pane.test.tsx src/composer/todo-pill.test.tsx src/panels/agent-tracks.test.ts src/components/sidebar/workspace-meta-row/meta-items.test.ts src/components/sidebar/display-preferences/row-items.test.ts src/workspace-tabs/explorer-sidebar.test.ts src/stores/panel-store/state.test.ts src/stores/workspace-layout-store.test.ts src/i18n/resources.test.ts --bail=1
```

## explorer-ports-tab

**the workspace's script ports open as a Ports tab**

The Ports list (`components/explorer-ports-pane.tsx`) was a fixed tab of the fork's compact Explorer. v0.14.0 deleted that Explorer (`compact-explorer-sidebar.tsx`) and runs every layout on ordinary workspace tabs, which dropped Ports. It is now a `ports` tab kind like Todo: a panel (`panels/ports-panel.tsx`), a launcher entry after Todo, and a singleton only the Explorer hosts, like Changes and Files. It is not a default Explorer tab, so the Explorer's tab count matches official. It could open in a main pane at first; that added a tile to the main pane's New-tab launcher and broke official's `explorer-pane-placement` spec, which clicks above the centred launcher.

```bash
npm test --workspace=@getpaseo/app -- src/workspace-tabs/launcher/internal/catalog.test.ts --bail=1
grep -A2 'kind: "ports"' packages/app/src/panels/panel-manifest.ts | grep -q 'supportedHosts: \["explorer"\]'
grep -q 'portsPanelRegistration' packages/app/src/panels/register-panels.ts
```

## replica-repaint-keeps-reply-in-tail

**a second cache prepare leaves the rows it already painted alone**

`prepareCachedTimeline` (`packages/app/src/timeline/viewed-timeline-sync.ts`) runs again whenever a chat is prepared after an earlier preparation settled. When the timeline is still `painted` from that same cached replica, upstream hands the painted rows back in as the live head, and `preserveReplacementHead` keeps the finished last reply there because its text starts with the canonical copy. A head row makes the latest turn read as open, so Collapse turns never folds it after a reload. Official's suite does not reach it: against an official daemon the reloaded app sends no directory cursor and gets a full agent snapshot, while against the fork daemon it resumes with a delta that changes nothing and the chat stays painted (observed in `turn-collapse.spec.ts`, the cause of the cursor difference not traced). The fork returns early when the painted rows are exactly the stored rows and there is no live head.

```bash
npm test --workspace=@getpaseo/app -- src/timeline/replica.test.ts -t "prepared again" --bail=1
```

## pending-open-before-agent-tabs

**a deep-linked tab is revealed before the workspace auto-opens its other agent tabs**

`workspace-screen.tsx` reconciles agent tabs as soon as the agents are known, but a pending open (`?open=agent:…`, a notification or a deep link) waits until the workspace list hydrates (`usePendingWorkspaceOpen`). In the gap the first auto-opened agent tab becomes active, and the pane's mounted-tab LRU keeps it mounted after the requested tab takes over, so its hidden composer duplicates every composer test id. Against the fork daemon workspaces hydrate about 1.4s after agents, and official's `composer-diff-stat` "only open tabs in this workspace" spec failed 4 of 5 runs (official daemon: 4 of 4 green). The fork skips tab reconciliation while a pending open target exists.

```bash
grep -A2 "Fork: a pending open" packages/app/src/screens/workspace/workspace-screen.tsx | grep -q "if (pendingOpenTarget)"
```

## live-user-message-flush

**commit provider user_message acks before the stream coalescer frame**

flush live user_message through the stream coalescer in the same turn as onmessage; disconnect flushes pending acks so submissions settle instead of hanging. (v0.8.0 upstream removed the session-store liveness map, so there is no store clearing to do; turns live on the Agent record and reconcile on catch-up. The offline chrome gating went with it: the drop-socket spec pins the working indicator visible after a drop, so hiding it while reconnecting contradicts the contract.)

```bash
npm test --workspace=@getpaseo/app -- src/timeline/ingest-agent-stream-event.test.ts src/timeline/turn-liveness.test.ts --bail=1
```

## assistant-delta-append

**live assistant chunks append; only canonical snapshots replace by prefix**

projected history snapshots replace a stored prefix by overlap, but live provider deltas always append: a delta that repeats the opening text (the closing `**` of a bold span is a prefix of the row) is new content, and prefix-matching it away drops characters from every streamed reply. snapshot overlap still replaces so a replica-painted prefix plus the full fence does not fuse into `Anno```mermaidflowchart`.

```bash
npm test --workspace=@getpaseo/app -- src/types/stream.test.ts --bail=1
```

## plugin-git-submodule-skip

**Git plugin installs start git-submodule only when the checkout has .gitmodules**

`git submodule` is a shell script, so on Windows it starts Git's MSYS `sh` with the staging checkout as its working directory. Windows runners stall MSYS process startup for minutes at a time, which hung installs past their test deadline and left the staging `checkout` busy (EBUSY on cleanup); upstream's own Windows unit job hits the same EBUSY in the legacy Git layout test. A checkout without `.gitmodules` has nothing to initialize, so the step is skipped. Upstream candidate.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/plugins/managed-source.test.ts -t "submodule" --bail=1
```

## plugin-head-turn-phase

**live-head plugin cards use the turn phase, not hardcoded streaming**

the stream head holds completed-but-not-yet-reconciled rows after a turn closes; rendering those plugin cards as `streaming` unconditionally strands them on the streaming template (a post-reload fetch that reconciles into head never flips them). pass `isTurnActive` so a closed turn completes head cards exactly like the chat message path does.

```bash
npm test --workspace=@getpaseo/app -- src/agent-stream/presentation.test.ts --bail=1
```

## paseo-backed-claude-subagent-prompt-cache-ttl

**5m prompt cache TTL for orchestrator-spawned Claude agents**

parented Claude agents created via create_agent default featureValues.prompt_cache_ttl=5m; explicit caller value wins verbatim; a non-parented Claude agent starts at 1h like any new agent ([claude-prompt-cache-warming](#claude-prompt-cache-warming), Defaults), and non-Claude agents are untouched; buildOptions maps the value onto the SDK env via CLAUDE_CODE_PROMPT_CACHE_TTL (5m/1h set it, default/missing/invalid unset, user env wins); prompt_cache_ttl (Cache window) select feature always visible for Claude Code agents (an existing agent with no stamped value shows 'default'; a draft shows the new-agent 1h); setFeature validates against default/5m/1h and marks the query for relaunch, because Claude Code reads CLAUDE_CODE_PROMPT_CACHE_TTL only when its process starts; cache warm-up defaults for these children follow [claude-prompt-cache-warming](#claude-prompt-cache-warming)

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/create-agent/create.test.ts packages/server/src/server/agent/providers/claude/agent.test.ts packages/server/src/server/agent/providers/claude/agent.env.test.ts packages/server/src/server/agent/mcp-server.test.ts --bail=1
```

## sidebar-background-heartbeat-indicators

**sidebar background heartbeat indicators**

Show running indicator for background tasks/shells with bash icon and heartbeat next-run pill in the sidebar. Keep a lone timer beside the title so adding a heartbeat leaves the row height unchanged.

```bash
npx vitest run packages/app/src/components/sidebar/workspace-meta-row/meta-items.test.ts packages/app/src/heartbeats/track-presentation.test.ts packages/app/src/background-tasks/track-presentation.test.ts --bail=1
```

## restart-recovery-policy

**restart recovery resumes running agents after any daemon stop, as upstream does**

Before acknowledging a new turn, wait for that agent’s pending snapshot write so an immediate restart sees the running state. Every daemon stop records the agents that are running, and the next start resumes them when `agents.resumeOnStartup` is on (off by default). On top of that, `PASEO_RESUME_ON_STARTUP` and `PASEO_RESUME_PROMPT` override the host config. An agent resumes only with a provider session, outside a cache warm-up ping, and in an unarchived workspace. An expired prompt cache does not stop the resume: the stop interrupted a turn the user asked for, and nothing else stops a running turn for cache expiry. From v0.15.900 to v0.15.920 restart recovery also required an unexpired cache, a rule the fork added when it took upstream's recovery, to keep a restart from writing a whole context again at full price. It skipped the agents a person most wants back: on a 5m window, a turn waiting more than five minutes on one tool call, a permission or a compaction reads expired, and so does any agent when the restart itself takes five minutes. CI runs the restart suite in the server's `test:integration`; until this change no CI job ran it, so nothing caught the skip. A pending rate-limit retry survives a stop and fires after the restart. A crash captures nothing, so a warm-up ping in flight at a crash resumes like any running agent. An earlier fork policy kept agents that a manual daemon stop had interrupted down until a prompt was accepted for them. It was dropped to match upstream: manual stops are rare, and the divergence was not worth keeping.

```bash
npx vitest run packages/server/src/server/daemon-e2e/daemon-restart-resume.e2e.test.ts --config packages/server/vitest.config.ts --bail=1
npx vitest run packages/server/src/server/agent/restart-recovery/eligibility.test.ts --config packages/server/vitest.config.ts --bail=1
grep -q 'isRestartResumeEligible({' packages/server/src/server/bootstrap.ts
! grep -q 'shouldSkipWakeForExpiredCache' packages/server/src/server/agent/restart-recovery/eligibility.ts
grep -q 'src/server/daemon-e2e/daemon-restart-resume.e2e.test.ts' packages/server/package.json
grep -q 'await restartRecovery.captureRunningAgents();' packages/server/src/server/bootstrap.ts
grep -q 'PASEO_RESUME_ON_STARTUP' packages/server/src/server/config.ts
```

## restart-recovery-marker

**a prompt that resumes an agent is a user message with a `resume` marker, and the app shows the marker**

Restart recovery and the rate-limit cooldown both send their prompt as an ordinary user message that carries a `resume` field with its reason. The app renders that message as `---- Agent recovery: {prompt} ----`, or the rate-limit label, in place of the bubble. A host from before this change still sends the old `resume` timeline item: the wire schema keeps parsing it, and the app drops it.

```bash
npm test --workspace=@getpaseo/app -- src/components/message-resume-label.test.ts src/types/stream.test.ts src/runtime/replica-cache/index.test.ts --bail=1
npx vitest run packages/protocol/src/messages.wire-compat.test.ts --bail=1
grep -q 'resume: z.object({ reason: z.string() }).optional()' packages/protocol/src/messages.ts
grep -q 'runOptions: { resume: { reason: "restart" } }' packages/server/src/server/bootstrap.ts
```

## restart-e2e-preloads-daemons

**the restart e2e loads each daemon process before its test starts**

`daemon-restart-resume.e2e.test.ts` restarts the daemon into two or three fresh processes per test, and each process loads the daemon from TypeScript source through tsx: about 9 s of CPU, 20-33 s on a 16-core dev box at load 45-55. Upstream forked each process at its restart, inside the test's 60 s, and polled for the background resume with vitest's 1 s default. On a busy box that poll ran out before the restarted daemon resumed the agent, and with a longer poll the 60 s ran out instead. The product was right: the restarted daemon resumed the agent 1.5 s after it started listening. `beforeEach` now forks three processes and waits until they have loaded, and a process creates its daemon on `start`. The fixture reports each prompt over IPC, and the tests wait for the resume prompt instead of polling files with a deadline. Under 24 busy loops on 16 cores, upstream's version failed all six process tests at their time limits (load 40-70). This one passed five; the sixth ran out of time in `beforeEach`, loading its processes at load 99.

```bash
npx vitest run packages/server/src/server/daemon-e2e/daemon-restart-resume.e2e.test.ts --config packages/server/vitest.config.ts --bail=1
grep -q 'fixtures = \[forkFixture(fixtureRoot), forkFixture(fixtureRoot), forkFixture(fixtureRoot)\]' packages/server/src/server/daemon-e2e/daemon-restart-resume.e2e.test.ts
```

## schedule-run-live-work

**a scheduled run keeps its workspace while the work it started is still running**

archiveOnFinish waits on live work instead of killing it: non-terminal background tasks (shells, monitors), provider heartbeats, active or paused Paseo heartbeats targeting the run agent, busy terminals in the workspace, running child agents, and — for a worktree run only — a schedule pointed inside the directory the archive would delete. Idle terminals and finished tasks do not pin the workspace. The deferred archive is retried until the work ends.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/schedule/live-work.test.ts packages/server/src/server/schedule/service.test.ts --bail=1
```

## browser-web-devtools-bridge

**daemon injects a devtools bridge into proxied preview HTML, and the Browser tab is reachable off Electron**

browser-preview rewrites text/html responses to splice a navigation, eruda and element-selector bridge into `<head>`; the web Browser pane drives it over postMessage for history, URL sync, devtools and element attachments. The pane itself lives in fork-owned `web-pane.tsx`, with upstream's `index.web.tsx` reduced to a shim that renders it. Every surface that opens a Browser tab is gated on `useWorkspaceBrowserAvailability`, not `getIsElectron()` — the resolver already answered true for web with a preview template and for Android with a tunnel, while the call sites hard-coded Electron and made the feature unreachable. Nothing is added to `server_info`; the injected script announces itself with a `ready` message, so `packages/protocol` is untouched. `PASEO_BROWSER_PREVIEW_URL_TEMPLATE` is in official's `DAEMON_SETTING_ENV_KEYS` (`packages/server/src/server/config-environment.ts`): config resolution only sees allowlisted variables, so v0.14.900 silently ignored the env var and only `daemon.browserPreview.urlTemplate` in config.json worked.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/browser-preview/html-injection.test.ts packages/server/src/server/browser-preview/inject --bail=1
npx vitest run packages/app/src/desktop/browser/pane/web-bridge.test.ts packages/app/src/desktop/browser/pane/web-navigation.test.ts packages/app/src/desktop/browser/pane/web-submit.test.ts packages/app/src/desktop/browser/pane/web-pane.test.tsx --bail=1
grep -q "createHtmlInjectionStream" packages/server/src/server/browser-preview/index.ts
grep -qF 'from "./web-pane"' packages/app/src/desktop/browser/pane/index.web.tsx
grep -q "showCreateBrowserTab = useWorkspaceBrowserAvailability" packages/app/src/screens/workspace/workspace-screen.tsx
grep -q "hasWorkspaceBrowser = useWorkspaceBrowserAvailability" packages/app/src/command-center/workspace-registration.tsx
! grep -q "showCreateBrowserTab = getIsElectron()" packages/app/src/screens/workspace/workspace-screen.tsx
! grep -q "persistenceKey || !getIsElectron()" packages/app/src/screens/workspace/workspace-screen.tsx
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/config-browser-preview.test.ts --bail=1
```

## nix-desktop-build-heap

**the Nix desktop build raises the Node heap for the Expo web export**

The fork bundle carries more modules than upstream's, so `expo export` exceeds the default ~2G heap and the macOS build dies with a jest worker SIGTERM. Release builds already size the heap per arch; the Nix derivation gets the same 4096 arm64 floor.

```bash
grep -q "max-old-space-size=4096" nix/desktop-package.nix
```

## fork-apk-setup-android-packages

**the fork APK release installs only `platform-tools`, not the removed `tools` package**

`android-actions/setup-android@v3` defaults to `packages: 'tools platform-tools'`, but Google removed the obsolete `tools` package from the SDK repository, so the default invocation dies with "Failed to find package 'tools'" (red since mid-September, including pre-sync main). The Gradle/Expo APK build only needs what the runner image already preinstalls plus `platform-tools`.

```bash
grep -q "packages: platform-tools" .github/workflows/android-apk-release.yml
```

## fork-apk-android-runner

**`ANDROID_RUNNER` picks the fork APK runner, scales `--max-workers`, and guards Namespace image gaps**

`publish-fork-android-apk` uses `${{ vars.ANDROID_RUNNER || 'ubuntu-latest' }}` so builds can move to larger Namespace runners without a commit. The small jobs around it stay on `ubuntu-latest`. `scripts/android-build-resources.mjs` computes `--max-workers` from cores and RAM (keeping `2` on GitHub's 4-vCPU / 16 GB runner) and enables the 10 GB `/mnt/paseo-swap` file only below 32 GB. Node setup runs before `emit-release-env.mjs`, missing CLI tools (`curl`, `jq`, `unzip`) are installed on demand, GitHub-specific toolchain cleanup paths are existence-checked, and `$ANDROID_HOME` is created and chowned if absent so minimal runner images work alongside `ubuntu-latest`. [fork-release.md](fork-release.md#android-runner) has the commands.

```bash
node --test --test-name-pattern "ANDROID_RUNNER" scripts/ci-workflow.test.mjs
```

## fork-apk-scripts-exist

**every npm script the fork APK job runs still exists**

The fork's `publish-fork-android-apk` job lives in official `android-apk-release.yml` and calls workspace scripts directly. Official v0.13 deleted `build:terminal-webview` with the WebView terminal renderer (#7639 upstream), the sync kept the step, and the `v0.14.900` tag's APK run died on "Missing script". The step is gone; native builds draw the terminal natively, and the Office preview webviews are committed generated files. The proof resolves each `npm run` in the workflow against the root or named workspace `package.json`, so the next script official removes fails here instead of on a release tag.

```bash
node -e 'const fs=require("fs");const g=require("path");const ws={};for(const r of ["packages","plugins"])for(const d of fs.existsSync(r)?fs.readdirSync(r):[]){const f=g.join(r,d,"package.json");if(fs.existsSync(f)){const j=JSON.parse(fs.readFileSync(f));ws[j.name]=j.scripts||{}}}const root=JSON.parse(fs.readFileSync("package.json")).scripts;const t=fs.readFileSync(".github/workflows/android-apk-release.yml","utf8");let bad=0;for(const [,s,w] of t.matchAll(/npm run ([\w:.-]+)(?:\s+--workspace[= ](@?[\w/.-]+))?/g)){if(!(w?ws[w]:root)?.[s]){console.error("missing script",s,w||"(root)");bad=1}}process.exit(bad)'
```

## claude-gateway-model-switch

**switch to and display CLIProxyAPI gateway models**

Mid-session `setModel` to a gateway model (muse-spark-_) failed with "Couldn't confirm model with the API" while the TUI accepted the same ID, and TUI-side switches displayed as first-party `claude-fable-5` after reload. On control-plane confirmation failure Paseo relaunches the query on the resumed session with the new model; `claude-fable-5-dd-_` wire IDs no longer normalize to the manifest and observed wire IDs decode back to raw catalog IDs for display.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/providers/claude/models.test.ts packages/server/src/server/agent/providers/claude/agent.test.ts --bail=1
```

## gateway-first-party-routing

**one `agents.gateway` routing shared by base claude/codex/opencode**

`agents.gateway` (or `PASEO_GATEWAY_*` env) routes the base providers through CLIProxyAPI without per-provider entries: the registry merges the Gateway env layer under explicit override env for claude/codex and passes the resolved routing to all three clients. Providers with their own routing (Anthropic keys, Z.AI, custom Codex endpoints) and every derived provider are exempt.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/gateway/config.test.ts packages/server/src/server/agent/provider-registry.test.ts packages/server/src/server/persisted-config.test.ts --bail=1
```

## gateway-detection

**Gateway detection without `X-CPA-*` headers plus explicit-routing skip**

Live Gateways omit `X-CPA-*` response headers on `/v1/models`, which silently disabled all discovery. Auto-detect paths now also accept behavioral proof — `claude-fable-5-dd-` listing ids on the Anthropic shape, a `models` envelope on the Codex shape — and first-party routing skips detection outright via `expectGateway`.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/gateway/models.test.ts packages/server/src/server/agent/providers/claude/cliproxy-models.test.ts --bail=1
```

## gateway-claude-launch

**Claude Gateway launch: WebSearch rule, image gating, immediate capacity**

Gateway-routed custom models disallow `WebSearch` unless the gateway advertises `cpa_capabilities.claude_web_search: true` (a proxy without the bit or with `false` still disallows it to prevent ungrounded or failing searches), gate image blocks on known `inputModalities` with a file-hint fallback, merge auto-persisted limits (now including modalities) into the running client's in-memory models so the first post-discovery session launches with resolved capacity.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/providers/claude/agent.env.test.ts packages/server/src/server/agent/providers/claude/cliproxy-models.test.ts --bail=1
```

## gateway-codex-discovery

**Codex Gateway discovery with bare-slug ids, context windows, and thread provider routing**

Gateway-routed Codex (first-party or a derived provider pointing at a Gateway) appends Codex-shape catalog rows — hidden skipped, reasoning levels mapped to thinking options, advertised context windows overlaid on base models, bare-slug ids routed by the synthetic `paseo:cliproxyapi` provider — to `model/list` results. The session's `codex app-server` starts on that provider through `-c` overrides when its model is advertised, because Codex 0.166 rejects a turn whose thread provider differs from the process's own.

Resuming a thread on that provider also sends the agent's model and effort. Codex ignores the thread's saved model and effort when a resume names a provider, so without them the thread resumes on the `config.toml` defaults and the chat shows a "recorded with model … but is resuming with" warning.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/providers/codex-app-server-agent.test.ts --bail=1
```

## gateway-claude-effort-identity

**Gateway Claude models get their advertised effort levels and their real name**

Gateway-routed Claude models take their effort levels from the Codex-shape catalog instead of one hardcoded set, and Claude Code is told the model's real name and capabilities through `ANTHROPIC_CUSTOM_MODEL_OPTION_*` / `ANTHROPIC_DEFAULT_FABLE_MODEL_*`. A model the catalog does not describe keeps the full set. The capability list uses the same `max_effort` / `xhigh_effort` tokens Claude Code's own model catalog carries.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/providers/claude/cliproxy-effort.test.ts packages/server/src/server/agent/providers/claude/cliproxy-models.test.ts --bail=1
```

## gateway-codex-cpa-window

**Codex launch and catalog use the CPA window and model catalog**

Gateway-discovered models and base models routed through CLIProxyAPI use their advertised context window instead of being capped to Codex's 272k fallback window (258k usable). The catalog overlays advertised context windows onto existing models, writes a merged `codex-model-catalog.json` for `codex app-server`, passes `model_context_window` in thread configuration, and preserves the full context window in usage tracking.

The catalog lives in the daemon's `$PASEO_HOME`. A provider `env` that sets `PASEO_HOME` overrides it; any other provider `env` (a derived provider's `OPENAI_*`) does not, so it cannot redirect the catalog to `~/.paseo`. Before this, a test run overwrote the real catalog with fixture rows, and gateway models absent from that file compacted at Codex's own default window. The repo-root vitest config sets a temp `PASEO_HOME` for the same reason.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/providers/codex-catalog.test.ts packages/server/src/server/agent/gateway/models.test.ts --bail=1
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/providers/codex-app-server-agent.test.ts --bail=1 -t "daemon PASEO_HOME"
```

## gateway-opencode-provider

**OpenCode Gateway provider injection with a live models map**

Every spawned OpenCode server gets an additive `cliproxyapi` provider record (openai-compatible adapter, options, models map built from live Gateway rows with trusted limits) so Gateway slugs register, list, and run sessions; user-defined `provider.cliproxyapi` wins entirely, and the Paseo catalog appends `cliproxyapi/<slug>` rows with the same trust rules.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/providers/opencode-agent.test.ts packages/server/src/server/agent/providers/opencode/bridge.test.ts packages/server/src/server/agent/providers/opencode-server-manager.test.ts --bail=1
```

## gateway-omp-litellm

**first-party Gateway routes base OMP through `LITELLM_*` env**

When `agents.gateway` is set and the base omp provider has no `LITELLM_BASE_URL`/`LITELLM_API_KEY` of its own, the registry injects the Gateway endpoint under explicit provider env. The binary exposes it as its `litellm` provider, so Gateway slugs, limits, and thinking levels appear in the OMP catalog as `litellm/<slug>` with no client changes; derived OMP profiles never inherit the routing.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/gateway/config.test.ts packages/server/src/server/agent/provider-registry.test.ts --bail=1
```

## gateway-quota

**per-model Gateway quota in the context-meter popover, hidden when unsupported**

The `gateway.quota.get` RPC (gated on `server_info.features.gatewayQuota`) maps the agent's Paseo model id to a Gateway slug and fetches `/v1/quota`, cached 60 seconds, only for Gateway-routed providers. Old Gateways without the route answer empty-body 404s; those and every other failure return `supported: false` and the popover renders nothing instead of an error. The sections mount inside each meter surface (sheet, tooltip, hover card), which unmount while closed, so reads and the stats poll only run while open.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/gateway/quota.test.ts packages/server/src/server/session/provider/provider-catalog-session.test.ts --bail=1
npx vitest run packages/protocol/src/messages.test.ts --bail=1
```

## agent-model-quota

**an agent can read the quota left for a model, from CLIProxyAPI and from this host**

An orchestrator choosing models could see only `list_profiles`' usage, which covers this host's logins. For a model CLIProxyAPI routes, those logins are not the ones that serve it, so the reading was missing or misleading. The `get_model_quota` tool takes `provider/model` entries and lists every account behind each: its type, plan, windows with the share used and left, reset times, and whether it is blocked and until when (`agent/tools/model-quota.ts`). CLIProxyAPI's `/v1/quota` is per model, so any full window there blocks the account. A host usage report covers a whole login, whose windows can belong to other models, so one full window reads `limited` and only all of them full reads `exhausted`. For a routed model the host's logins are still listed, marked `servesModel: false`. A source that did not answer reads `unknown` with a note, never as room.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/tools/model-quota.test.ts --bail=1
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/mcp-server.test.ts -t "get_model_quota" --bail=1
```

## gateway-claude-cpa-window

**Claude launch uses the CPA window for non-manifest models only**

Non-official CPA rows such as Space Bunny and MiMo advertise their window, but Claude ignored it and launched at 200k. Those rows now use the advertised window. First-party manifest ids are left alone: the 200k row, its `[1m]` variant, and Opus 5.5 at 1M. CPA reports the base id as 1M, which would collapse that pair.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/providers/claude/cliproxy-models.test.ts packages/server/src/server/agent/providers/claude/agent.test.ts --bail=1
```

## cliproxyapi-config-name

**first-party routing is `agents.cliproxyapi`, not `gateway`**

The config key is `agents.cliproxyapi`. Env is `PASEO_CLIPROXYAPI_*`. The meter's account section is titled "CLIProxyAPI account" (it was "CLIProxyAPI quota" while it listed every account's quota). The quota RPC is `cliproxyapi.quota.get`, gated on `server_info.features.cliproxyapiQuota`.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/gateway/config.test.ts packages/server/src/server/persisted-config.test.ts --bail=1
```

## gateway-latest-request

**CLIProxyAPI last-request stats in the context-meter tooltip, polled while it is open**

The `cliproxyapi.stats.get` RPC (gated on `server_info.features.cliproxyapiStats`) reads `/v1/last-request-stats`, and the meter's tooltip renders a "CLIProxyAPI latest request" table next to quota: first token and generating above a rule, then the derived total, throughput, and age. It polls every 3s while the tooltip is open and stops with it, so someone watching throughput sees it move without a closed tooltip costing anything. A missing route, an unrun model, and a bad key all hide the section. CLIProxyAPI renamed the route from `/v1/last-request-tps` to `/v1/last-request-stats` in v8.0.902 with the body unchanged and the old path dropped. Because the feature shipped unreleased, Paseo also renamed its own RPC from `cliproxyapi.tps.get` to `cliproxyapi.stats.get` rather than carry a wire alias forever for a name that was never public.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/gateway/stats.test.ts packages/server/src/server/session/provider/provider-catalog-session.test.ts --bail=1
npx vitest run packages/protocol/src/messages.test.ts --bail=1
cd packages/app && npx vitest run --project unit src/gateway-stats --bail=1
```

## cache-warm-blocked-account

**every cache warm-up first confirms the CLIProxyAPI account serving the agent can still serve; otherwise it lets the cache expire and says why**

A warm-up only keeps the cache of the account that serves the session. When that account cannot serve, the Gateway rejects the warm-up or moves the session to another account and writes the whole context there cold. The user's rule (2026-11-11): every warm-up checks the serving account, and when it can no longer serve, the warm-up does not go out and the cache expires. So right before a ping, a fork warm-up, an idle-cap compaction or a question close is sent, `AgentCacheWarmManager` asks `readWarmUpAccountBlock`. The session route names the serving account (a native fork's root session, as for "Served by"), and `/v1/quota` for the agent's model says whether that account can serve. Both reads go through the shared caches with a 10-second maximum age. The warm-up is skipped when the account's quota window is at 100% (`quota`), when it is in cooldown (`cooldown`, which on CLIProxyAPI also covers an account unavailable or disabled for the model), when the model's quota list no longer shows it (`unlisted`: disabled, removed, or it stopped serving the model), when the route already names another account than the one that served the agent's last request (`moved`: the route's `since` is more than 5 seconds after the agent's last recorded request; the Gateway stamps a request's start, so the agent's own last request switching accounts is not a move), when the Gateway answers its own 404 envelope for the session (`untracked`: never served, or idle past its hour, so it would pick an account afresh), and when the Gateway has no `/v1/session-route` (`unsupported`). Two accounts can share a masked label, so `quota` and `cooldown` need every quota row behind the label to agree. A Gateway without `/v1/quota` still names the account and its cooldown through the route, and the check goes on that alone.

The check fails closed for a Gateway-routed agent: a read that throws, times out, gets an error status other than a plain 404, or an unparseable body is `unconfirmed`, and nothing goes out. A warm-up that goes out unchecked can write the whole context cold on another account (a CI owner's 1h warm-up switched accounts with reason `error` and wrote 462k tokens, about $3.69), while a skipped one costs at most the cache. A transient failure should not cost the cache, so while a warm-up 20 seconds later can still land with 10 seconds to spare, the manager reads again then (`retryAt` on the pause; the popover says "checking again shortly"), and only gives up when no retry fits. Only an agent the Gateway does not route warms unchecked, and that is decided per model, the way the session's launch env is: `ProviderSnapshotManager.isGatewayRoutedModel` asks the provider's client (`AgentClient.isGatewayRoutedModel`, which the registry's client wrapper forwards), and the Claude client answers with `shouldRouteClaudeModelThroughCliproxyapi`, so a Claude model CLIProxyAPI did not advertise, which launches with the local login, warms unchecked. v0.15.911 asked per provider (`isGatewayRouted("claude")`, true whenever a Gateway is set), so such a session, which the Gateway never saw, read as `untracked` and none of its warm-ups went out. The session-route watcher takes the same per-model answer, so it no longer looks those sessions up. Up to v0.15.910 the check failed open: an unrouted session, an account the quota list did not show, a disabled or errored account and a failed read all reported no block and warmed. That kept warm-up working on Gateways and accounts the check could not read, and was the cheaper call while only quota and cooldown blocks were known to cost money. The 462k cold write was a warm-up that went out to an account the Gateway was already failing over from, so the user made the check strict. `fetchGatewaySessionRoute` and `fetchGatewayQuota` report `failed` beside `supported` so the check can tell "the Gateway did not answer" from "this Gateway has no such route"; the UI still reads only `supported`.

A skipped warm-up pauses warm-up until the agent's next request of its own, like the idle-cap pause. The snapshot's optional `cacheWarmPause` carries the reason, the account (the blocked one, or for `moved` the one the session moved to; empty when none is known, because apps before v0.15.911 require the field) and the time it recovers. The pause is saved on the agent record, so its reason survives a restart, and the popover says "Paused · s\*\*\*b used up its 5h quota (back 14:05) · resumes on your next message". It needs no `server_info` gate, because it is daemon-pushed state that older daemons never send. Each idle stretch whose warm-up stops with the cache still warm journals one `warm-up-stop` line in the prompt-cache journal: the account reasons above, `capped` (the idle cap without a compaction), `failed` (a warm-up that did not reach Anthropic), `parent-answers` and `off` (warm-up switched off while warm). The history response carries them as `warmUpStops`, gated on `server_info.features.cacheWarmStopReasons`, and Session cache insights put each on the expired miss whose gap it fell in ("Warm-up skipped: … , cache left to expire"), or above the request list while no request has followed yet.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/gateway/warm-up-account.test.ts packages/server/src/server/agent/gateway/quota.test.ts packages/server/src/server/agent/gateway/session-route.test.ts --bail=1
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/provider-snapshot-manager.test.ts -t "routes Claude per model" --bail=1
grep -q "isGatewayRoutedModel: inner.isGatewayRoutedModel" packages/server/src/server/agent/provider-registry.ts
grep -q "providerSnapshotManager.isGatewayRoutedModel(provider, model)" packages/server/src/server/bootstrap.ts
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/agent-cache-warm.test.ts -t "serving account check|why the warm-up left the cache to expire" --bail=1
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/prompt-cache-journal.test.ts packages/server/src/server/agent/agent-projections.test.ts --bail=1
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/agent-manager.test.ts -t "429 schedules no rate-limit" --bail=1
grep -q "readAccountBlock: readServingAccountBlock" packages/server/src/server/bootstrap.ts
grep -q "lastRequestAtMs: resolvePromptCacheAnchorMs(agent)" packages/server/src/server/bootstrap.ts
cd packages/app && npx vitest run --project unit src/prompt-cache/warm-up-stop.test.ts src/prompt-cache/prompt-cache-explorer.test.ts src/prompt-cache/use-prompt-cache.test.ts -t "serving account is blocked|describeAccountPause|describeWarmUpStop|warm-up let an expired cache" --bail=1
```

## wake-up-hold-blocked-account

**an automated wake-up waits while the CLIProxyAPI account serving the agent is blocked and due back within 30 minutes**

A request to a blocked account makes the Gateway move the session to another account, which re-reads the whole context cold. In the orchestrator's own analysis, 7 of 9 cache misses in 1,638 requests were automated wake-ups (heartbeats, agent messages, a restart resume, a tool step) that landed while its account was cooling down or out of quota, each re-reading about 200k tokens. Nothing waits on those wake-ups, so `WakeUpHolds` (`agent/wake-up-hold.ts`) holds them: right before a heartbeat fire claims its run (`ScheduleService.runSchedule`; a manual run is never held, since a person asked for it), a batch of agent messages or finish notifications is dispatched (the agent-message delivery in `websocket-server.ts`), or a restart resume is sent (`restartRecovery` in `bootstrap.ts`), it asks the same serving-account check warm-ups use (`readWarmUpAccountBlock`, see [cache-warm-blocked-account](#cache-warm-blocked-account)). It holds only for `quota` or `cooldown` with a return time, until 15 seconds past that time (the check's 10-second cache plus slack), then checks again: still blocked with a later return inside the horizon keeps waiting, anything else sends. Every other case sends at once: no return time, a return more than 30 minutes after the hold began, a return after the cache expires (less 30 seconds; the miss would happen anyway), `moved`, `untracked`, `unlisted`, `unsupported`, `unconfirmed`, a check that throws, an agent the Gateway does not route (`isGatewayRoutedModel`, so the check answers null), and an agent with a turn running, whose requests reach the Gateway anyway. 30 minutes: CLIProxyAPI cools an account down for seconds to minutes after a 429 and names the reset of a used-up quota window, so most blocks end inside it; a longer wait delays work an agent was asked to do by more than the miss is worth, and a 1h cache left idle that long is near expiry anyway. The miss is cheaper than a stranded agent.

A message a person types never comes through here: the send path in `session.ts` dispatches it directly. It also releases the agent's holds, because its turn makes a request of its own (a request after the hold began, or a running turn, releases them through `noteActivity`). A heartbeat's repeats coalesce on `schedule:<id>`: while a fire waits, the service counts the schedule as running, so later ticks skip it, and any repeat that does reach the hold is counted on the held one. A waiting fire has claimed no run yet. It claims one only when it goes out, and the claim moves the cursor past the hold, so the schedule does not fire twice to catch up. A fire that never goes out (a repeat, or the daemon stopping during the wait) is recorded as a skipped run ("An earlier fire is waiting for the serving account", "The daemon stopped while this fire waited for the serving account"). Like any skipped trigger, it uses up none of the schedule's `maxRuns`, and a crash during the wait leaves no `running` run for recovery to count as failed. Until release v0.15.913's review the fire waited inside its run, which recorded such a fire as a succeeded run against `maxRuns`.

Holds are saved to `$PASEO_HOME/wake-up-holds.json`. A hold that saves a prompt (restart resumes, and the plain-text agent messages of a batch) also saves the send options of the path that held it. An agent message is re-sent with the batch's `unarchive` (true unless every message opted out), turn behaviour, session mode and permission clearing, and a restart resume with `unarchive: false` and no turn behaviour, as the live restart dispatch sends it. Until the v0.15.913 review, redelivery always sent `unarchive: false` and steered, which silently dropped a held message whose recipient was archived before the restart. On start, `restore` re-checks each such hold against its original deadline and sends it when the account is back. The other holds are dropped because their source fires again: the heartbeat's schedule, and a notification's finish subscription, which counts a notification delivered only once it is dispatched. A batch can hold both kinds, because delivery folds a child's report and its finish notification into one steer. Its message half is saved on its own, so a crash loses neither half. A message with images is not written to disk: the hold logs a warning naming it, and a crash during the hold loses it. A wake-up is sent, or a restored one re-sent, only once the saved file no longer lists it, so a crash during the send cannot restore it and send it again.

At shutdown the saved holds stay. A held message or heartbeat is deferred to the next start, and the parts of a held batch that were not saved (its notifications and image messages) go out at once. A held notification-only batch is also sent at once, as before. A wake-up whose account check was still running when shutdown saved the holds is added to the saved file before it reports deferred.

Fork warm-up (v2) does not remove the need to hold. Since cache-warm-blocked-account, every warm-up, the fork included, is skipped while the serving account is blocked, so under either method the cache on a blocked account is left to expire at its TTL, and the hold is what keeps the next request on that account while the cache lasts. A fork does keep an agent warm while its _turn_ waits on a question or permission; that is a different block and needs no hold.

The hold shows as one `notification` timeline row when a wake-up starts waiting ("Heartbeat held: s\*\*\*b is cooling down, back at 14:20 UTC. It goes out then, so the cache is not re-read on another account."; the daemon writes its own time zone) and, while any wait, as the snapshot's optional `wakeUpHold`, which Session insights show above the tiles ("Heartbeat held · s\*\*\*b is cooling down (back 14:20) · goes out when it's back"; several read "3 wake-ups held"). It needs no `server_info` gate: it is daemon-pushed state older daemons never send, like `cacheWarmPause`, and the timeline row is an existing item type.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/wake-up-hold.test.ts --bail=1
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/schedule/service.test.ts -t "serving account|waited for the account" --bail=1
grep -q "await this.holdAgentMessages(batch)" packages/server/src/server/websocket-server.ts
grep -q 'outcome.status === "deferred" ? plan.sendAtShutdown : batch.prompt' packages/server/src/server/websocket-server.ts
grep -q "const send = heldWakeUpSend(entry);" packages/server/src/server/bootstrap.ts
grep -q "wsServer.wakeUpHolds = wakeUpHolds" packages/server/src/server/bootstrap.ts
grep -q "then(() => wakeUpHolds.restore())" packages/server/src/server/bootstrap.ts
grep -q 'kind: "restart",' packages/server/src/server/bootstrap.ts
grep -q "await wakeUpHolds.close()" packages/server/src/server/bootstrap.ts
grep -q "wakeUpHold: AgentWakeUpHoldSchema.optional()" packages/protocol/src/messages.ts
grep -q "prompt-cache-insights-wake-up-hold" packages/app/src/prompt-cache/prompt-cache-insights-dialog.tsx
cd packages/app && npx vitest run --project unit src/prompt-cache/warm-up-stop.test.ts -t "describeWakeUpHold" --bail=1
```

## compaction-holds-prompts

**no prompt reaches an agent while it compacts; held prompts go out one at a time, in arrival order**

Official Claude refuses a steer while it compacts, and the manager's fallback for a refused steer replaces the turn. So an agent message, a finish notification or a person's steered message that arrived during an auto-compaction interrupted it and started as a new turn, which compacted again on top of it; a message sent to interrupt cancelled the compaction outright. The fork passes every prompt in `startAgentRun` through `PromptDispatchGate` (`agent/prompt-dispatch-gate.ts`). It admits one prompt per agent at a time, in arrival order, and none between the provider's `compaction` row with status `loading` and the `completed` row or the turn's end. A steer or an interrupt overtaken by a compaction after admission waits it out (`steerOrReplaceActiveTurn`, `replaceAgentRun`) instead of replacing the turn. The Claude adapter refuses a steer only while its compaction marker is open (status `compacting` to `compact_boundary`), because the gate lets prompts go at the boundary, before Claude's summary message arrives; the summary is still hidden (`compactSummaryPending`). A person's held message is answered with `deliveryStatus: "queued"`, an optional response field compact-then-send already sends, so it needs no capability gate. The lifecycle rule lives in [Prompts while an agent compacts](agent-lifecycle.md#prompts-while-an-agent-compacts).

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/agent-manager.test.ts -t "agent compacts|held by a compaction|during its admission" --bail=1
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/providers/claude/agent.test.ts -t "compact boundary on" --bail=1
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/mcp-parity.e2e.test.ts -t "Wake-ups during a compaction" --bail=1
```

## gateway-session-route

**the context meter and the timeline name the CLIProxyAPI account serving the agent, and cache insights charge misses to account switches**

The `cliproxyapi.session_route.get` RPC (gated on `server_info.features.cliproxyapiSessionRoute`) maps the agent to the canonical session id CLIProxyAPI keys its routing by (`claude:`, `codex:`, or `header:` for OpenCode, plus the persisted provider session id) and reads `/v1/session-route`, cached 15 seconds. The meter details show the serving account (its quota row, or "Served by" when the quota list has no row for it) and the newest switch; see [gateway-accounts-window](#gateway-accounts-window) for the rest of the account section. A daemon watcher reads the same route once per finished turn, two seconds after it ends because the Gateway records requests asynchronously, and saves each account change on the agent (`gatewayAccounts`, newest 12 on the snapshot) and in the prompt-cache journal. It reads per turn rather than on a timer so an idle agent costs nothing. A switch whose first request missed the cache inside the cache window carries that request's `missAt`; a miss after the window stays the expiry's, as cache insights already judge it. The app draws "Served by <account>" above the first prompt and above every prompt answered by a different account, with the switch, its cause and "cache lost"; cache insights list that request as "miss · account switched". The first version appended a `notification` item after the reply instead, and skipped switches from before the daemon started, since it kept no record of what it had announced. That was enough to notice a switch, but it never named the account an unswitched session ran on, and a notice after the reply could not explain the cache miss at the prompt that paid for it. Saving the changes on the agent fixes both and deduplicates across restarts. A Gateway without the route, an unrouted agent, and an unserved session all hide everything.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/gateway/session-route.test.ts packages/server/src/server/agent/gateway/session-route-watcher.test.ts packages/server/src/server/session/provider/provider-catalog-session.test.ts --bail=1
grep -q 'attachGatewaySessionRouteWatcher' packages/server/src/server/bootstrap.ts
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/prompt-cache-journal.test.ts --bail=1
npx vitest run packages/protocol/src/agent-cache-warm.test.ts -t findGatewaySwitchMiss --bail=1
cd packages/app && npx vitest run --project unit src/gateway-session-route src/prompt-cache/prompt-cache-explorer.test.ts --bail=1
```

## gateway-accounts-window

**the context meter shows only the serving CLIProxyAPI account; every account lives in an All accounts window**

The meter details listed every CLIProxyAPI account that serves the model, collapsed past three. With 12 accounts the open list still ran the desktop hover card off the screen. The details now show the account serving the agent, one line counting the others and an "All accounts…" button, and the desktop hover card (official `context-window-meter.tsx`) caps its height at the window height minus a margin and scrolls its content. The button opens `GatewayAllAccountsDialog` beside the card, which closes the sheet on the phone and disables the hover card on desktop so the card does not float over the dialog. The window picks any gateway model from the provider catalog and reads quota for it with the existing RPC, so it needs no new RPC or `server_info` gate. On the agent's own model the serving account is pinned to the top of the list, above the usable-then-blocked order; the first QA run left it partway down, where it was hard to find. Claude manifest rows the gateway advertises are tagged `cliproxyapiAdvertised` in `cliproxy-models.ts`, since only discovered rows carried a gateway marker. The full behaviour is in [docs/cliproxyapi.md](cliproxyapi.md#accounts-in-the-meter-and-the-all-accounts-window).

```bash
grep -q "onOpenAllAccounts={openAllAccounts}" packages/app/src/components/context-window-meter.tsx
grep -q "HoverCard disabled={isAllAccountsOpen}" packages/app/src/components/context-window-meter.tsx
grep -q "maxHeight: Math.max(160, height - POPOVER_SCREEN_MARGIN)" packages/app/src/components/context-window-meter.tsx
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/providers/claude/cliproxy-models.test.ts -t "leaves first-party 200k and 1M variants alone" --bail=1
cd packages/app && npx vitest run --project unit src/gateway-quota src/gateway-session-route --bail=1
```

## gateway-unmanifested-minor-release

**a first-party minor release the manifest does not list is a gateway row, not a spelling of the major it extends**

`normalizeClaudeRuntimeModelId` folds `claude-sonnet-5-5` onto `claude-sonnet-5` because the fallback match is unanchored. `appendCliproxyModelsToClaudeCatalog` skips every row that normalizes, so a new Anthropic minor release advertised by the Gateway was silently dropped from the Claude catalog and never reached Claude Code. The fallback match now refuses to fold a trailing 1-2 digit minor; a 3+ digit run stays foldable so dated spellings (`claude-opus-5-20260724-v1:0`) still resolve.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/providers/claude/models.test.ts packages/server/src/server/agent/providers/claude/cliproxy-models.test.ts --bail=1
```

## cliproxyapi-terminal-tui-routing

**terminal tabs route harnesses through CLIProxyAPI, via generated shims**

A terminal tab launches harnesses as ordinary child processes, so the agent path never injects gateway routing there. Paseo writes `claude`, `codex`, and `opencode` shims into a shim directory under `$PASEO_HOME` (`harness-shims`, or `cmd-shims` on Windows where the wrappers are `.cmd`) and prepends that directory to terminal PATH; OMP reads `LITELLM_*` from env and needs no shim. Env alone would not do: Codex only accepts its `model_providers` map from argv, and injected env would put three gateway credentials in front of every unrelated process in the shell. Shims are rewritten per terminal create, so a gateway edit reaches new terminals without a daemon restart. `PASEO_CLIPROXYAPI_DISABLE_SHIM=1` bypasses one invocation. Terminal-only by construction — the shim directory never reaches provider env, where the agent path already injects the same routing. The create request carries the routing as `gatewayRouting`. Keep the [worker protocol](terminal-worker.md#protocol-versions) and the CLI upgrade fixture on the same version so older workers drain.

What a terminal gets is routing, not the full launch contract. A Claude terminal receives the endpoint and key only: Claude asks `/v1/models` for a model's id and description, so a Gateway model is one it does not recognise and runs at its 200k default no matter what the Gateway advertises. The agent path sets the window because it knows the model before launch; a TUI session picks afterwards. `ANTHROPIC_CUSTOM_MODEL_OPTION_*` and the Fable naming are likewise agent-path only. Do not read the shims as parity with the agent path — Codex and OpenCode terminals do reach their advertised limits, Claude does not.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/terminal/harness-shims.test.ts packages/server/src/terminal/harness-shim-writer.test.ts packages/server/src/terminal/harness-routing.test.ts packages/server/src/terminal/worker-terminal-manager.test.ts --bail=1
grep -q "TERMINAL_WORKER_PROTOCOL_VERSION = 8" packages/server/src/terminal/terminal-worker-protocol.ts
grep -q "const currentProtocolVersion = 8" packages/cli/tests/46-daemon-terminal-worker-upgrade.test.ts
```

## gateway-codex-catalog-shape

**Gateway-discovered Codex rows are normalized to the `ModelInfo` shapes Codex parses**

Gateway `/v1/models` rows arrive as `supported_reasoning_levels: [{ effort }]` with no `description` and `visibility: []`. Written verbatim into `codex-model-catalog.json`, Codex's app-server rejects the file (`missing field description`, `invalid type: sequence, expected string or map`) and every Codex spawn exits code 1. `normalizeCodexCatalogModel` fills level descriptions from the effort and maps visibility arrays to `"list"`/`"hide"`; `resolveCodexModelCatalogPath` treats stale pre-normalization files as absent so the next Gateway refresh rebuilds them.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/providers/codex-catalog.test.ts --bail=1
```

## gateway-boot-catalog-cache

**the daemon resolves provider catalogs before resuming, and keeps a raw-response gateway cache**

Discovery was lazy, so a gateway model resumed at boot launched with no `CLAUDE_CODE_MAX_CONTEXT_TOKENS`, Claude Code assumed 200K, and the resumed transcript was compacted against that wrong ceiling. When a gateway is configured, boot waits up to two seconds for `refreshSettingsSnapshot` before restart recovery resumes agents, concurrent with `listen` so the daemon still starts promptly; without a gateway nothing waits. Catalog responses are cached one file per request URL under `$PASEO_HOME/cache/cliproxyapi/`; a live catalog always wins, the cache stands in only when the gateway returned no models, and having neither logs the 200K assumption instead of failing silently. `PASEO_DISABLE_GATEWAY_CACHE=1` skips the cache and is set by both vitest configs, so no suite writes a gateway cache into a real `$PASEO_HOME`.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/gateway/http-response-cache.test.ts packages/server/src/server/agent/providers/claude/agent.env.test.ts --bail=1
grep -q 'void bootCatalogWarmup$' packages/server/src/server/bootstrap.ts
grep -q 'then(() => restartRecovery.resumePending())' packages/server/src/server/bootstrap.ts
```

## voice-speak-rows-push-to-talk

**collapsed Speak history rows and push-to-talk voice input**

Speak tool calls render as collapsed badges (mic icon + "Spoke" + first-line preview, markdown on expand). Voice mode gains a persisted Always / Push-to-talk toggle with client-side transmit gating (chunks dropped unless transmitting, release commits the utterance via `voice_audio_chunk.isLast` + `commitUtterance`).

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/session/voice/voice-turn-controller.test.ts packages/server/src/server/session/voice/voice-session.test.ts --bail=1
npm test --workspace=@getpaseo/app -- src/voice/voice-runtime.test.ts --bail=1
grep -q "commitUtterance" packages/server/src/server/session/voice/voice-turn-controller.ts
grep -q "pushToTalk" packages/app/src/voice/voice-runtime.ts
grep -q 'testID="speak-message"' packages/app/src/components/message.tsx
```

## voice-dictation-ai-polish

**Polish and Translate for voice-dictated drafts**

While recording, the dictation overlay has a Polish button and a Translate button that shows the language it writes in. One tap stops the recording, rewrites the transcript on the host (`voice.dictation.polish`, `voice.dictation.translate`) and puts the result in the composer. The user reads it and sends it. If the rewrite fails, the transcript lands in the composer and a toast says so. The composer's + menu also translates typed text, with Undo; it is there only while there is text, so the idle composer gains nothing.

The target language is `features.dictation.translateTo` (Settings → Voice, default English). It is saved on the host, so every device translates into the same language.

Both rewrites use the custom metadata endpoint when it is set up, and otherwise a small model the Gateway lists (`gateway/model-ids.ts`: the newest Haiku, Gemini Flash, or GPT mini, trying the next one when an account is used up). Until v0.22.905 Polish ran on the custom endpoint only, which left the button there but failing on hosts that had just the Gateway. The app hides both buttons when the host has neither (`hasRewriteModel`).

```bash
npx vitest run packages/protocol/src/messages.voice-dictation-polish.test.ts --bail=1
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/session/voice/voice-dictation-rewrite.test.ts --bail=1
npx vitest run packages/client/src/daemon-client.test.ts --bail=1 -t "dictation polish"
npm test --workspace=@getpaseo/app -- src/voice/use-dictation-rewrite.test.ts src/voice/dictation-rewrites.test.ts src/composer/input/dictation-rewrite.test.ts src/i18n/resources.test.ts --bail=1
npm test --workspace=@getpaseo/app -- --project=browser src/components/dictation-rewrite.browser.test.tsx --bail=1
grep -q "voice.dictation.translate.request" packages/protocol/src/messages.ts
grep -q "confirmDictationForPolish" packages/app/src/hooks/use-dictation.ts
grep -q 'testID="voice-translate-to"' packages/app/src/screens/settings/voice/voice-page.tsx
```

## cliproxyapi-speech-transcription

**dictation and voice STT via CLIProxyAPI `POST /v1/audio/transcriptions`**

Speech-to-text sites (`features.dictation.stt`, `features.voiceMode.stt`) accept `provider: "cliproxyapi"`, reusing the configured `agents.cliproxyapi` gateway URL and API key against `/v1/audio/transcriptions` with `chatgpt-transcribe` as the default model (or any custom transcription model CLIProxyAPI serves). Settings → Voice exposes `CLIProxyAPI` as an STT provider alongside Local and OpenAI.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/speech/providers/cliproxyapi/config.test.ts --bail=1
npm test --workspace=@getpaseo/app -- src/screens/settings/voice/voice-settings.test.ts src/screens/settings/voice/speech-provider-form.test.ts --bail=1
grep -q 'DEFAULT_CLIPROXYAPI_STT_MODEL' packages/server/src/server/speech/providers/cliproxyapi/config.ts
```

## mobile-keep-screen-awake

**Keep Screen Awake setting holds a wake lock while the app is open**

`keepScreenAwake` (default on) persists in app settings with a General → Display toggle on native only. KeepScreenAwakeController holds the `paseo:keep-screen-awake` expo-keep-awake tag while the app is open, gated on settings load so opted-out cold starts never flash a transient lock. The tag is distinct from the voice runtime's `paseo:voice`, so toggling the setting never drops a lock an active voice session needs.

```bash
npx vitest run packages/app/src/hooks/use-settings/storage.test.ts --bail=1
npm test --workspace=@getpaseo/app -- src/components/keep-screen-awake-controller.test.tsx src/screens/settings/general/keep-awake-section.test.tsx --bail=1
grep -q "keepScreenAwake" packages/app/src/hooks/use-settings/storage.ts
grep -q "paseo:keep-screen-awake" packages/app/src/components/keep-screen-awake-controller.tsx
grep -q "KeepAwakeSection" packages/app/src/screens/settings-screen.tsx
```

## files-pane-upload

**upload files into the workspace Files pane via toolbar button or drag-drop**

The Files pane toolbar gains an Upload button (system picker) and the pane accepts file drops. The target is the selected folder, else the selected file's parent, else the workspace root; existing names go through confirm-then-overwrite, enforced server-side by the `overwrite` flag with `alreadyExists` on conflict. Transport is `fs.entry.upload.request/response` over the binary file-transfer frames: the daemon stages in `PASEO_HOME/uploads`, then temp-copies onto the destination filesystem and renames over the target, so the original survives a failed replace and the executable bit is preserved. Dropped folders are skipped with a toast. Gated on `server_info.features.fsEntryUpload`, so old daemons hide the button and disable drop.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/file-explorer/service.test.ts packages/server/src/server/session/files/workspace-files-session.test.ts packages/server/src/server/file-upload/index.test.ts --bail=1
npx vitest run packages/client/src/daemon-client.test.ts --bail=1 -t "upload"
npm test --workspace=@getpaseo/app -- src/file-explorer/upload-target.test.ts src/components/file-drop/partition-dropped-files.test.ts src/composer/attachments/drop.test.ts src/i18n/resources.test.ts --bail=1
grep -q "fs.entry.upload.request" packages/protocol/src/messages.ts
grep -q "moveStagedUploadIntoWorkspace" packages/server/src/server/file-explorer/service.ts
grep -q "fsEntryUpload" packages/app/src/components/file-explorer-pane.tsx
```

## schedule-skip-while-active

**a schedule can skip a trigger while an earlier run is still active**

Upstream only refuses to start a schedule twice in the same process (`runningScheduleIds`). A nightly schedule whose agent the user keeps open for review would start a second agent the next night. `skipWhileActive` (off by default) skips a due trigger while an agent an earlier run created is unarchived, read from agent storage so it survives a restart; for an agent-target schedule it skips while the agent has a turn in flight. The skip is decided inside the serialized claim in `claimDueRun`, appends a run with `skipReason` (status `succeeded`, so older clients still parse it; back-to-back skips update one entry with `skipCount` so a short cadence does not grow the log per trigger), sets `lastSkippedAt`, advances `nextRunAt`, and does not count toward `maxRuns`. Manual runs are never skipped. App, CLI (`--skip-while-active`) and MCP (`create_schedule`, `update_schedule`, `create_heartbeat`) expose it; the app gates on `server_info.features.scheduleSkipWhileActive`. User-facing semantics: `public-docs/schedules.md#skip-while-a-previous-run-is-active`.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/schedule/service.test.ts --bail=1
npx vitest run packages/cli/src/commands/schedule/shared.test.ts --bail=1
npm test --workspace=@getpaseo/app -- src/schedules/schedule-form-model.test.ts --bail=1
grep -q 'describe("ScheduleService skipWhileActive"' packages/server/src/server/schedule/service.test.ts
grep -q "scheduleSkipWhileActive: true" packages/server/src/server/websocket-server.ts
grep -q 'skipWhileActive: z' packages/server/src/server/agent/tools/paseo-tools.ts
grep -q 'schedule-skip-while-active-switch' packages/app/src/components/schedules/schedule-form-sheet.tsx
```

## schedule-list-live-updates

**the schedules list follows runs, skips and completions without a reload**

Upstream refetches the schedule list only after the app's own mutations or a reconnect, so a run, skip or completion the daemon records on its own tick stayed invisible until reload. `ScheduleStore` reports every write and delete, `ScheduleService.subscribeToChanges` exposes it, and a session emits `schedules.changed` (payload `scheduleId`) while a client subscribes to it. The app subscribes in `runtime/fork-session-events.ts` when `server_info.features.scheduleChangedEvents` is set and invalidates the schedules query in `session-context.tsx`. Clients from before explicit event subscriptions never receive it (`legacyWantsEvent`).

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/schedule/schedules-changed.e2e.test.ts --bail=1
grep -q 'test("reports the runs and skips it records on its own ticks"' packages/server/src/server/schedule/service.test.ts
grep -q 'client.on("schedules.changed"' packages/app/src/contexts/session-context.tsx
grep -q 'observeEvents(\["schedules.changed"\])' packages/app/src/runtime/fork-session-events.ts
```

## scheduled-agent-prompts

**schedule a prompt on any running agent with one-shot timers or calendar cadences**

The composer toolbar gains a Schedule prompt action (CalendarClock icon) beside the Send button, shown once the draft has text (a schedule fires a prompt, so an empty draft has nothing to schedule; `shouldShowScheduleButton`). The schedule sheet supports one-shot timer presets ("In 15 minutes", "In 30 minutes", "In 1 hour", "In 2 hours", "In 4 hours", "Tomorrow 9:00") and custom cron, prefilled with the composer draft. On schedule, the composer clears, a confirmation toast appears, and the scheduled prompt appears in the Heartbeats / Scheduled Prompts track above the composer with countdown labels ("in 30m"). Scheduled prompts target the agent with `asUserMessage: true` and `maxRuns: 1`. On fire, the daemon delivers the prompt directly to the agent as a real user message (waiting if an active turn is in-flight) rather than wrapping it in a system notification envelope, so the user's prompt appears in the conversation timeline and the agent runs autonomously. Gated on `server_info.features.scheduledPrompt`.

```bash
npx vitest run packages/protocol/src/schedule/cadence.test.ts packages/protocol/src/schedule/types.test.ts --bail=1
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/schedule/service.test.ts -t "agent-target schedule" --bail=1
npm test --workspace=@getpaseo/app -- src/schedules/schedule-cadence-options.test.ts src/schedules/schedule-form-model.test.ts src/heartbeats/select.test.ts src/composer/schedule-prompt.test.ts --bail=1
grep -q "scheduledPrompt" packages/protocol/src/messages.ts
grep -q "asUserMessage" packages/server/src/server/schedule/service.ts
grep -q "composer-schedule-button" packages/app/src/composer/input/input.tsx
```

## rate-limit-cooldown-auto-resume

**automatically resume agent sessions after API rate limit and model cooldown recovery**

When API quota exhaustion or model cooldown occurs and a recovery time is known, the daemon schedules a timer to automatically resume the session by sending `Resume - rate limit cooldown has ended` as a user message whose `resume` marker has reason `rate_limit_retry`; the app shows that message as the rate-limit marker. The UI surfaces an active cooldown banner and composer track pill with live countdowns and "Resume now" / "Cancel auto-resume" controls. The recovery time comes from one of two places. A provider that can read it from its own error puts it on the `turn_failed` event as `rateLimitResetsAt`, and that wins: Codex reads `codexErrorInfo: "usageLimitExceeded"` (or `rateLimitExceeded`), takes the time from the "try again at 4:45 PM" text it rendered from the error's `resets_at` (host-local clock, next day once the time has passed, plus the minute Codex truncates; `providers/codex/usage-limit.ts`), and falls back to the used-up windows of its last `account/rateLimits/updated`; OpenCode reads a 402/429 `APIError`'s `resets_at` / `resets_in_seconds` body or `Retry-After` header (`providers/opencode/quota-reset.ts`). Otherwise the daemon looks for the `RETRY_AFTER:<UTC_DATETIME>` marker that the fork [iamriajul/CLIProxyAPI](https://github.com/iamriajul/CLIProxyAPI) writes into the error text, which is how Claude resumes: Anthropic and upstream CLIProxyAPI errors carry no recovery time. A Codex session behind that gateway never shows the marker, because Codex parses the gateway's JSON error and writes its own message; through v0.15.920 only the marker was read, so a Codex agent that hit its ChatGPT limit sat idle past the reset. The host and agent setting hints name both sources. Nothing here switches accounts: the gateway picks the account, and a usage-limit error reaching the agent means it had none left for that model. The feature is enabled by default with a host-level setting (`autoResumeOnRateLimit`) and per-agent tab settings ("Agent settings..." modal, stored in agent labels as `rate_limit_auto_resume`). While a rate limit cooldown timer is active, scheduled agent heartbeats are skipped to avoid redundant provider requests and timeline noise. A cache warm-up turn never schedules a resume, whether it failed or completed with the 429 as its reply: a warm-up has no work to resume, and the resume would be a real turn that writes the whole context cold. Until v0.15.903 only the failed-turn path skipped warm-ups, so a warm ping that met a 429 Claude Code reported as text could wake an idle agent hours later. Pending retries survive daemon restarts via `pending-rate-limit-auto-resumes.json` and are restored before schedules run. `AgentManager.setRateLimitCooldown` publishes only a real change: every turn start cancels auto-resume, and publishing that no-op clear sent an idle snapshot that reached the app after `turn_started`, flickering the running indicator and jumping the timeline 69px.

The sidebar display menu's "Cooldown only" (`cooldownOnly` in the sidebar view store, below "Warm cache only") keeps the workspaces where any unarchived agent has a resume scheduled (`rate-limit-cooldown/cooldown-workspaces.ts`), so you can see what will pick itself up and what needs you. An agent whose auto-resume was cancelled has no cooldown and is left out. With both filters on, a workspace must match both.

```bash
npm test --workspace=@getpaseo/app -- src/rate-limit-cooldown/cooldown-workspaces.test.ts src/stores/sidebar-view-store.test.ts --bail=1
grep -q "cooldown.keys.has(key)" packages/app/src/components/sidebar/workspaces/internal/model-provider.tsx
grep -q "clearCooldownOnly()" packages/app/src/components/sidebar/empty-states.tsx
grep -q '"Cooldown only",' packages/app/e2e/browser/sidebar-mobile-menu-sheets.spec.ts
grep -q '"Cooldown only",' packages/app/e2e/browser/sidebar-project-filter.spec.ts
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/agent-rate-limit-auto-resume.test.ts --bail=1
npx vitest run packages/server/src/server/agent/agent-manager.test.ts -t "absent rate-limit cooldown" --config packages/server/vitest.config.ts --bail=1
npx vitest run packages/server/src/server/agent/agent-manager.test.ts -t "reset time its provider reported" --config packages/server/vitest.config.ts --bail=1
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/providers/codex/usage-limit.test.ts --bail=1
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/providers/codex-app-server-agent.test.ts -t "Codex usage-limit reset" --bail=1
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/providers/opencode/event-translator.test.ts -t "quota reset time|Retry-After" --bail=1
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/schedule/service.test.ts -t "agent-target schedule skips execution when rate limit cooldown is active" --bail=1
npm test --workspace=@getpaseo/app -- src/screens/workspace/use-workspace-agent-settings.test.tsx src/components/message-resume-label.test.ts --bail=1
grep -q "autoResumeOnRateLimit" packages/protocol/src/messages.ts
grep -q "resume?: { reason: string }" packages/protocol/src/agent-types.ts
grep -q "agent-settings" packages/app/src/screens/workspace/workspace-tab-menu.ts
grep -q "RateLimitCooldownBanner" packages/app/src/rate-limit-cooldown/rate-limit-cooldown-banner.tsx
```

## prompt-cache-journal-codex-opencode

**Codex and OpenCode sessions keep the prompt-cache journal and Session cache insights, without warm-up**

The journal, the composer cache pill and Session insights were built for Claude, the only provider that reported each request's cache split. Codex and OpenCode now report it too, on the same `usage.requestCache` field, so they share the one journal (`$PASEO_HOME/prompt-cache/`) and dialog; there is no second implementation. Neither gets warm-up, compaction at the cap or the stop at expiry: the pill shows their status as "The provider manages the cache", their request history, misses and the Session insights link, and nothing else. Session insights leave out what only warm-up and Cache windows give meaning to: the Warm-ups request filter, which window covers each idle gap, and the per-window cost comparison (`warmUp` in the dialog, `windowAdvice` in `session-insights/sections.tsx`). QA on a dev daemon showed them telling a Codex user that "only warm-up keeps these warm". The sidebar's red miss number stays Claude-only, because it exists to prompt a warm-up decision these providers do not have.

- **Codex** (`providers/codex/request-cache.ts`) reads `thread/tokenUsage/updated`: `last` is the one model request, and an update whose `total` did not grow is a resend, not a request. Usage reported outside a running turn (a resumed thread restoring its totals) is not journalled. OpenAI's `input_tokens` includes the cached reads and Codex reports no writes for OpenAI (`cacheWriteInputTokens` is 0), so the input a request did not read is taken as written, because OpenAI caches every prompt by itself, and the entry carries `writeInferred`. Hits and misses then follow from the reads by the same 90% rule as Claude. The pill's last-prompt line ends in "(inferred)", and the pill and the insights dialog say the numbers are inferred. A non-zero `cacheWriteInputTokens` (a provider that bills writes) is used as reported.
- **OpenCode** (`readOpenCodeRequestCache` in `opencode-agent.ts`) journals each `step-finish` part, which is one model request, once per part id, with OpenCode's own `cache.read`, `cache.write` and `input` (input excludes both). A model that reports no cache fields journals as a request without a prompt cache, like GPT through Claude Code.
- Usage replayed from history is never journalled (`fromHistory`); the request was journalled when it ran.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/providers/codex-app-server-agent.test.ts -t "Codex prompt-cache requests" --bail=1
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/providers/opencode/event-translator.test.ts -t "step-finish" --bail=1
npx vitest run packages/protocol/src/agent-cache-warm.test.ts -t "inferred cache writes" --bail=1
npm test --workspace=@getpaseo/app -- src/prompt-cache/prompt-cache-pill.test.tsx -t "journal" --bail=1
npm test --workspace=@getpaseo/app -- src/prompt-cache/session-insights/sections.test.tsx -t "GapsSection" --bail=1
```

## session-insights

**Session insights show what a session did over time, summed up on the host**

The window answers, in this order: how much work, context and cache trouble the range holds (tiles), what happened when and how large the context was then (one time axis with a lane each for context, actions, time worked, compactions, misses, warm-ups and messages), what filled the context, which turns stand out, and what the cache cost. Everything describes the range on screen: the whole session, its last 7 days, 24 hours or hour, or a bar zoomed into. A chosen bar lists its own requests under the chart. The chart used to be one bar per run of requests, which hid the hours an agent waited and could not show anything that is not a request.

- **Two sources, joined on the host.** Requests and compactions come from the prompt-cache journal; tool calls and messages come from the stored chat (`timeline_rows`), so sessions from before this window have them too. Nothing new is recorded. When a session is older than its journal, the window says from when requests are known. Rows a rewind retired are counted, because that work ran and used context.
- **A worker thread** (`packages/server/src/server/agent/session-insights/`) reads both through its own read-only database connection. One busy session on this fork's host stores 116,000 chat rows, 180 MB, and 50,000 requests, 10 MB; the app used to fetch all 10 MB. Reading the chat takes over ten seconds from a cold disk, so it goes newest first and answers after 1.2 s with `reading.readFromMs`; the app asks again until it is complete. The worker keeps the last four sessions indexed, reads only new rows after that, and exits after two idle minutes.
- **The answer is bounded** by the slots the screen has room for and short lists, about 20 KB for that session. Slots have lengths a person can name and start on the viewer's hour or day (`slots.ts`).
- **"What filled the context" is an estimate.** The growth between two requests is shared among the tool calls and messages stored between them by their size, at 3.5 characters a token; the rest is the agent's thinking and replies. A jump names its largest tool call only when that call explains a quarter of it: the largest jumps on real sessions were long stretches of thinking next to a small command.
- **A warm-up fork's size is not drawn as context**, because the fork adds a tail the agent never sends.
- **Work on a model without a prompt cache stays on the axis**, in the time worked and in the gaps, because the agent did it at that context size. The cache figures leave it out: requests, hits, misses, warm-up payback and what each window would have cost. A switch to or from such a model counts as no growth, since each provider counts the same context in its own tokens.
- `agent.insights.get` and `agent.insights.requests.list` are gated on `server_info.features.sessionInsights`; on an older host the window asks for an update.
- `chartBlue`, `chartOrange` and `chartAqua` in `theme.ts` are the first colors for kinds of data. The set was checked for color-blind separation in both themes; a fourth hue fails that check, so a fourth series is grey.

```bash
npx vitest run packages/server/src/server/agent/session-insights --config packages/server/vitest.config.ts --bail=1
npm test --workspace=@getpaseo/app -- src/prompt-cache/session-insights --bail=1
grep -q "agentManager.setSessionInsights(sessionInsights)" packages/server/src/server/bootstrap.ts
grep -q "sessionInsights: true" packages/server/src/server/websocket-server.ts
test -f packages/app/e2e/browser/session-insights.spec.ts
```

## git-remote-poll-quiet

**stop remote git fetch and PR polling after 6 quiet hours**

A workspace directory leaves the 180s `git fetch` and the forge PR retain when it is archived, or when no connected client has it open and its newest non-archived agent `updatedAt` is 6 hours old or older. Exactly 6 hours is out. An open client keeps the directory in the set even when every agent clock is stale. The open workspace is `client_heartbeat.openWorkspaceId`. The focused tab is not a workspace, and a files or git tab sets neither focused id. Old clients omit the field and pin nothing. Boot reads the stored agent records, because `listAgents()` is empty until a session resumes.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/git-remote-poll/git-remote-poll.test.ts --bail=1
grep -q "listAgentsIncludingInternal" packages/server/src/server/bootstrap.ts
```

## precise-relative-time-resets

**dynamic, precise relative time duration for quota resets and usage windows**

Reset and run-out labels keep the next-smaller unit: 24h or more reads days and hours (`1d 5h`), under 24h reads hours and minutes (`5h 30m`), exact boundaries drop the remainder (`1d`, `5h`), under an hour reads minutes (`45m`), and under a minute reads `<1m`. v0.14.0 localized these durations (`providerUsage.duration.*`), so the fork adds a remainder to upstream's `RelativeDuration` and joins the two localized units with a space. `formatPreciseDuration` and `formatCountdownClock` serve the prompt-cache countdowns.

```bash
npm test --workspace=@getpaseo/app -- src/usage/format.test.ts --bail=1
```

## claude-prompt-cache-warming

**automatic prompt cache warming for long-running Claude Code agent sessions**

Cache warm-up keeps a Claude Code session's Anthropic prompt cache alive just before it expires, in the way the host setting `daemon.cacheWarmMode` (Host settings, "Warm-up method") picks. v1, `ping`, is the default: the agent gets a natural ping ("AFK for a bit, keeping you alive. Reply with 'ok' only.") as a turn, which needs an idle agent and leaves the ping and its "ok" in the transcript. v2, `fork`, is experimental: warm-up goes through a throwaway fork of the session (`ClaudeAgentSession.warmPromptCache`), and the server advertises `server_info.features.cacheWarmFork` only in that mode, so the app shows the pre-fork behaviour under v1. Forks were the only way from v0.14.904 to v0.14.906, because they warm running and blocked agents and keep transcripts clean. They went behind the setting because a fork is a new Claude Code session: `X-Claude-Code-Session-Id` carries the fork's own ID, so a gateway that keeps sessions sticky to accounts (CLIProxyAPI with `session-affinity` and round-robin) binds it to a fresh account, which holds none of the session's cache. On 3 November four of nine fork warm-ups read only the shared ~12k system prefix and wrote the rest, up to 522k tokens, on another account, while the agent's own requests still hit theirs. The fork now names the session it forks: its flag settings set `ANTHROPIC_CUSTOM_HEADERS` to `X-Claude-Code-Session-Id: <session id>` (`routeAsSession`), which replaces Claude Code's own header (checked against Claude Code 2.1.316 with a local stub), so the gateway routes it to the session's account. v1 stays the default until v2 has run clean. The v2 fork: one request with the session's own launch options plus `resume`, `forkSession`, `persistSession: false` and `maxTurns: 1`, at the warm-up effort and thinking (see Timing), with no MCP servers, hooks, tools or instruction files (`CLAUDE_CODE_DISABLE_CLAUDE_MDS` in its flag settings). A resumed Claude Code process re-reads CLAUDE.md and auto-memory and appends every file that changed since the transcript's copy, in full, to its prompt; the agent's own process never sends that, so up to v0.15.907 each fork wrote it to the cache for nothing (27-33k tokens per warm-up on a 620k Opus session, the global and project CLAUDE.md having changed since it started). The transcript keeps the session's copies, so the prefix is unchanged, and the fork now ends with a short "no longer present" list, the ping and Claude Code's MCP-disconnected notice. Captured with a logging stub on that session's transcript (Claude Code 2.1.318): system, tools and all 1,091 earlier messages were byte-identical with and without the variable, and the fork's tail fell from 67k to 5k characters. Nothing reaches the agent, so it warms an idle agent, a running turn and a turn blocked on a question or permission alike, and leaves nothing in the transcript. Measured with Haiku 5.5 on Claude Code 2.1.314 through a logging proxy: the fork read the whole prefix (53,854 tokens) also while the session waited on a permission, MCP servers are deferred tools whose names already sit in the transcript so a fork without them read it all too, and the session's own request 8 minutes after its last, 4 after the fork, still read the whole prefix, so the fork's read restarts the TTL for the session. The warm-up reads the cache figures from the fork's own `message_start` and stops at the first `result` after it. A session whose background tasks (Monitor, `run_in_background`) are still running makes the resumed fork report them first and end that report with an empty `result` (`origin.kind: "task-notification"`, `num_turns: 0`) before the prompt's request starts (Claude Code 2.1.316). Up to v0.14.905 the warm-up stopped at that result, recorded nothing, and so ended the idle stretch after one attempt: a 700k session with Monitors running lost every warm-up and rewrote 679k tokens on its next turn. `buildTimelinePromptIndex` keeps v1 pings out of the chat outline and the stream renders them as a compact `CacheWarmedMarker`. Under v2, a session that cannot fork, or whose fork missed the agent's cache, gets the ping.

- **Only an explicit Cache window can be warmed.** `cache_warm` is listed and honoured only when `prompt_cache_ttl` is `5m` or `1h`; Auto hides it. Auto is Claude Code's choice: 1 hour on a subscription within its limits, 5 minutes on an API key, Bedrock, Vertex, a CLIProxyAPI gateway, or once the account is on overage. Paseo sees that choice only after the fact, in the TTL a cache write is billed at, so it cannot plan a warm-up ahead of the first write. The first version (#134 to #136) assumed Automatic meant 1h for user sessions and 5m for children. That was right for a subscription-only setup and wrong for every gateway or overage session.
- **The countdown starts at the last request, not at turn end.** Anthropic restarts the TTL when it processes a request, and one turn makes many requests. The Claude provider attaches `requestCache` (read, write and uncached tokens, and the write's TTL from `usage.cache_creation`) to the `usage_updated` it emits on each main-thread `message_start`; `AgentManager` stamps it as `promptCache.lastRequest` and keeps the turn's first request as `promptCache.turnFirstRequest`, which the pill shows as the last prompt's cache hit, and `promptCache.observedTtl`, the TTL of the latest write. All three persist on the agent record. Turn end (`lastResponseAt`) is only the fallback for records written before samples existed. Turn end was the first anchor because it was the only timestamp on hand; a long final answer ate the warm-up margin and the ping landed on a dead cache.
- **Timing.** 1h windows warm 58 minutes after the last request, capped at 12 pings per idle stretch; 5m windows warm at 4 minutes, capped at 10, so they cover about 40 idle minutes. They warmed at 4m30s until pings were seen to start 289-290 s after the last request on a 500k context, and some only at 314-322 s, after the window; a ping goes through Claude Code, its prompt hooks and the request's start, so it needs a minute of margin. Those are each window's maximum. The popover's "Cap per idle stretch" slider sets an agent's own cap, from 1 to the window's maximum, stored daemon-side in `featureValues.cache_warm_max_pings` like `cache_auto_compact` (`AgentManager.setAgentFeature` rejects anything but a whole number from 1 to 12) and carried on the snapshot as `cacheWarmMaxPings`; the daemon applies it with `applyCacheWarmMaxPings`, clamped to the window it is warming, so a 12 set under 1h is 10 under 5m. The slider shows only on a host with `server_info.features.cacheWarmMaxPings`, because an older daemon ignores the value. A slider of one step per warm-up, not a number field, because the range is at most 12 and each step reads as the minutes it covers. A real prompt resets the cap, and a warm-up turn does not: `AgentManager` marks the turn a warm-up before the provider starts it and skips cancelling the watchdog for it, because that cancel resets the count; it once ran for every turn, so the idle-cap compaction left the pill at 0/N. `totalWarmPings` counts every warm-up over the agent's life and never resets; the snapshot carries it, and Session insights mark the same warm-up requests on their time axis. Only a request that touches the agent's cache moves the anchor (a fork that missed does not), so a ping that fails or is skipped does not count and stops that idle stretch instead of retrying. Both methods run a warm-up at the model's lowest effort only on a model marked `effortChangeKeepsCache` in the Claude model manifest (`resolveClaudeWarmUpRequestSettings`): Opus, Sonnet and Haiku 5.5 and Fable 5.1 and 5.2, where changing effort keeps the cache. That list is a user ruling, not re-probed per model. The fork sets the effort at its launch, and thinking off where the model allows it; the v1 ping lowers the running process with `applyFlagSettings({ effortLevel })` for its turn (`lowestWarmUpEffort` on the run options) and restores the configured effort when the turn ends, refusing a steer into the ping meanwhile. The ping keeps thinking as configured, because on Claude Code 2.1.314 neither `setMaxThinkingTokens(0)` nor `alwaysThinkingEnabled` turns adaptive thinking off mid-session. Any other model warms at the agent's own effort and thinking in both methods, so the request matches the cached prefix. The idle-cap compaction is a warm-up turn but keeps the agent's own effort, because it writes the summary the agent continues from. A warm-up only has to answer "ok", and higher effort spends output tokens before the reply. Measured: a different effort or thinking setting read the whole cached prefix (Opus 5.5, 73k: low effort read 72,986 and wrote 14; Haiku 5.5 fork with thinking off read 53,938). v0.14.903 lowered every warm-up turn's effort on every model; forks (v0.14.904) dropped that for the ping turn because the idle-cap compaction was then the only warm-up turn and it should not run lowered, and the fork lowered effort on every model. When v1 came back as the default, its pings ran at the agent's own effort; the ping now lowers it again, through its own run option so the compaction is left alone, and both methods leave older models untouched.
- **Effective TTL.** The countdown, the warm-up timing and the shell cap all run on one TTL: the latest observed write, else the Cache window, else 5m (`resolveEffectivePromptCacheTtl`). The observed write comes first because a Cache window change reaches Claude Code only when its process relaunches, and Automatic is visible only in writes. A relaunch keeps the observation in the provider and in `promptCache.observedTtl` alike: the cached entries keep their TTL until the new process writes, and its first request comes before any tool call. 5m is the fallback because treating a 5m cache as 1h lets it expire unseen.
- **What it waits on.** Under v2, through a fork, the watchdog warms idle, errored, running and blocked agents, and an open question or pending permission stays open: a parent agent's or the user's answer still lands in a warm cache. Only the idle-cap compaction is a turn, so it needs an idle agent with nothing pending; otherwise the cap lets the cache expire. The ping path (v1, `daemon.cacheWarmMode: ping`, the default, for every session; under v2, a session that cannot fork or whose fork missed) needs an idle agent, so the watchdog skips running turns. At the deadline it answers for the user who is away, so the turn ends and the ping can go out: it denies their unanswered `AskUserQuestion` with `CACHE_WARM_QUESTION_PAUSE_MESSAGE` and sets `promptCache.questionClosedAt` (the "Question closed while you were away" badge), and denies a pending permission, such as a command the auto-mode classifier flagged, with `CACHE_WARM_PERMISSION_PAUSE_MESSAGE` and records the tool and command as `promptCache.permissionClosed`. The chat then shows "Permission closed while you were away" with the command and **Run it now**, which sends the agent the go-ahead (`buildClosedPermissionGoAheadPrompt`), and the session list shows the same badge; the user's next message clears both. Both messages are in the user's voice and name no cache, because they reach the model and the transcript. A child agent's question or permission is left to its parent. Up to v0.15.907 the ping path skipped pending permissions and let the cache expire while the user was away. The popover reads "Permission closes in m:ss" only on a host with `server_info.features.cacheWarmClosesPermissions`; an older host keeps "Paused while awaiting permission". The cost that drove forks: an owner blocked 16 and 30 minutes on its parent's answer rewrote 633k and 657k tokens, which v1 still pays and v2 avoids.
- **Sessions a fork cannot warm.** A fork starts no MCP servers. The tools of a server that loads eagerly (the `context7` plugin's, for example) are still part of the prefix, and the fork gets them from the prompt Claude Code recorded in the transcript. A session launched with `snapshot: false`, because it was stored before Paseo kept a receipt for that record or because its appended prompt changed, has no usable record. Its fork sent fewer tools, read nothing and wrote the whole context to a cache nobody reads: two sessions on one host wrote 549k tokens that way on 26 Dec 2026, while 21 sessions with a record never missed. `ClaudeAgentSession.canWarmPromptCache` is false for them, so they warm through the v1 ping, which needs an idle agent. They get a record back after a compaction: Claude Code drops the old one there, so the next launch may record the current prompt (`reattachPromptRecord`, which reads the transcript backwards for the latest compaction, `recorded-prompt.ts`). The compaction rewrote the cache anyway, and the launch sends the same prefix as the process before it.
- **A fork that misses the agent's cache.** The contract check covers the causes we know; this catches the rest, such as a Claude Code update on a host. A fork kept the cache only when it read what the agent's own latest request left there (`promptCache.ownRequest`: its read plus its write). The 50% and 90% shares cannot tell: the first bad fork writes a cache of its own and the later ones read 98% of the context from that one, so on 26 Dec 2026 one session's ten bad forks after the first counted as hits while its cache expired. The rule flags 12 of that day's forks, all in the two sessions with the fault, and allows a shortfall of 256 tokens (`FORK_WARM_MISS_SLACK_TOKENS`), because on other days two harmless forks fell 2 and 84 short and no real miss fell less than 800 short. A fork that ends after the cache expired cannot read it, and renews it by writing the context again, so its write counts too; without this, 89 late forks in two months of journals would have been blamed. It judges nothing when it cannot tell: the fork ran within 30 s of the agent's own request or beside it, a compaction, a rewind or a model change came since, or the record predates `ownRequest`. A missed fork is a miss each time (`warmUpMissed` on the history entry, "did not keep the cache" in the insights), so the red count and the miss limit see it. It leaves the countdown on the last request that did touch the agent's cache, spends none of the cap, and a ping goes out at once, while the last minute of the window is left. `promptCache.forkWarmMiss` then keeps the agent on the ping, across a daemon restart too, until a compaction or the agent's first request from a new process (`AgentSession.runtimeId`). The user is told once per such stretch, for a subagent as well, because its parent is told nothing. The notification goes out with the reason `error`, since clients drop a reason they do not know and `finished` is off by default; it does not mark the agent unread or failed.
- **The v2 contract check.** The fork warm-up relies on six Claude Code behaviours, each measured on one version: the fork's `ANTHROPIC_CUSTOM_HEADERS` replaces Claude Code's own `X-Claude-Code-Session-Id` (2.1.316); with `CLAUDE_CODE_DISABLE_CLAUDE_MDS` the fork sends the session's system prompt, tools and history and no changed instruction file (2.1.318); a `forkSession` + `persistSession: false` fork leaves the session's transcript as it was, so a relaunch resumes without the ping; a fork sends the recorded eager MCP tools without starting their servers (2.1.358); a compaction drops the recorded prompt (2.1.358); and with `DISABLE_AUTO_COMPACT` the fork of a session that is about to compact reads the context instead of compacting it (2.1.358). Without that variable the fork summarised the whole context, sent the short summary, and left the session's cache to expire. `providers/claude/agent.cache-warm-fork.local.e2e.test.ts` runs the Claude Code on `PATH`, the one the daemon launches, against a local stub of the Messages API and checks them all, so an upgrade that breaks one fails before it ships. It needs no model, gateway or account. It runs in `npm run fork:verify` (the command below) and before every fork release ([fork-release.md](fork-release.md#required-sequence)); it is a `*.local.e2e` test, so CI, which has no Claude Code, does not run it. Its test names carry the version it checked. Each test was seen to fail with its behaviour removed: without `routeAsSession`; without the variable; resuming in place with the session persisted; with the fork sent `snapshot: false`, or a session without the record forked anyway; and with the old record still in place after the reopen, or never recorded again; and without `DISABLE_AUTO_COMPACT`.
- **Running turns are warmed.** Every request the agent makes restarts the countdown (`AgentCacheWarmManager.onRequestRecorded` re-times the warm-up and ends the idle stretch's count), and a turn that waits on a tool, a subagent, an MCP call or a Monitor is warmed through the fork like an idle agent. A fork's request is a warm-up that belongs to no turn, so the agent's next request still continues its turn (`recordPromptCacheRequest`). The pill and the sidebar count down to the next warm-up during a turn on a host with `server_info.features.cacheWarmFork`; before forks a ping would have queued behind the turn, so the pill showed `cache · expired` when the window passed inside it, and still does on an older host.
- **Foreground shell cap.** A PreToolUse hook (`providers/claude/foreground-shell-cap.ts`, matcher `Bash|PowerShell`) denies a foreground Bash or PowerShell call whose `timeout` exceeds `FOREGROUND_SHELL_CAP_MS` for the effective TTL: 250 s on 5m, 58 minutes on 1h. The reason names the tool, the cap and `run_in_background`; background calls are exempt. Input it cannot read, or a `timeout` that is not a finite number, is denied as well. It denies instead of clamping because Claude Code shortens a requested timeout silently, and a call that reaches its timeout is moved to the background (or stopped where auto-backgrounding is off), so the model never sees a refusal naming the cap. SDK callback hooks still run under `disableAllHooks`, so internal agents are capped too. It is a hook, not a `BASH_MAX_TIMEOUT_MS` env overlay, because Claude Code applies user, project and local settings `env` over the spawn env, and a launch-time value cannot follow the observed TTL. A call with no `timeout` gets Claude Code's default, which the hook cannot see and which PowerShell reads from the same variable, so Paseo pins `BASH_DEFAULT_TIMEOUT_MS=120000` in the flag settings layer, which outranks every settings file except managed policy. Upstream's `settings-argv` test pins the flag env exactly, so it expects this value too. Background calls keep Claude Code's 2-hour cap: in Claude Code 2.1.312 the only thing that lowers it to the foreground max is an internal tool-context field (`shellWallCapMs` in the bundle), which no SDK option exposes and Paseo cannot set.
- **Self-started turns.** A turn Claude Code starts by itself (a task notification) ends on the autonomous path, whose run settles after the idle state is published. `AgentManager` re-arms the watchdog once that run settles; before, the watchdog saw the still-tracked run as busy and the cache expired.
- **Restarts.** `AgentCacheWarmManager.bootstrap` arms loaded agents and idle stored agents that are not loaded yet. The warm-up loads them (`ensureAgentLoaded`) and then forks. It runs after boot restart recovery and the rate-limit bootstrap, even when either fails.
- **Request history.** `recordPromptCacheRequest` (protocol) records every main-thread request of a Claude, Codex or OpenCode session (Codex and OpenCode without warm-up, see [prompt-cache-journal-codex-opencode](#prompt-cache-journal-codex-opencode)): its kind (turn start, a later request in the turn, or a warm-up), its read/write/uncached split, the gap since the previous request and, on a turn start, the time since the latest request that was not a warm-up. One entry per request, not per prompt, because each request reads or writes the cache on its own, and a miss in the middle of a turn (a tool call longer than the window) costs as much as a miss on return. A usage report whose read, write and uncached counts are all zero carries no accounting, so it is not an entry. A request belongs to its turn by the turn's id and start time (`promptCacheTurnKey`). A provider session numbers its turns from 1, so a session resumed after its runtime stopped (the sweep at cache expiry, a restart) reuses `foreground-turn-1`; keyed on the id alone, the first request after a resume continued the previous turn, so it had no away time and the activity chart missed the gap. A request is a hit when it read at least 90% of the agent's own context as of the previous request (`PROMPT_CACHE_PREVIOUS_READ_RATIO`, stored as `previousInputTokens`). That is the previous request's input, except after a v2 fork warm-up (`forkWarmUp` on the sample): the fork's tail (its ping and Claude Code's resume notices) never joins the agent's context, so the state carries the agent's own size as `contextInputTokens` and a fork leaves it. Up to v0.15.907 the request after a fork was measured against the fork's input, so a full read of the agent's prefix (read 635,565 of a 668,636 fork input) was labelled "miss · dropped while warm" and counted in the red number. The cache holds what the previous request sent, so a request that appends a large tool result is still a hit when it reads all of that. The 90% is because an expired cache can still read the shared system prefix, which is most of a small context. Records written before `previousInputTokens` existed fall back to reading at least half of their own input (`PROMPT_CACHE_HIT_RATIO`). A request that neither read nor wrote the cache (`hasNoPromptCache`) is neither a hit nor a miss: Claude Code sent it to a model with no prompt cache, GPT or Gemini through CLIProxyAPI, which reports no cache fields. It is journalled with its model, kind and gap, and left out of `promptCache.totals`, the pill's bars and every insights count and chart; the dialog names how many there were and on which models. It does not move the cache either: the countdown, the observed TTL, the context the next request is measured against and the last prompt's hit stay on the agent's latest request that had a cache, so a switch back to Claude is measured against Claude's own prefix (`latestTurnId` keeps turns apart meanwhile), and a session begun on GPT has nothing to warm until Claude first writes, which counts as a fresh session's first write. The tokens decide, not the model id: on this host all 973 GPT and Gemini requests journalled read and wrote 0 and every Claude request did one or the other, so entries written before `model` existed are judged the same way, and a gateway Claude id that `isClaudeModel` rejects (`-dd-`) still counts. Up to v0.15.911 they were ordinary requests, and 1,468 of the 1,499 mid-turn misses on this host were GPT and Gemini requests: hidden while the agent stayed on that model, but inflating the red count and insights once it switched back. A fresh session's first request is never a hit: it has no earlier request to read, even when the API reports a read of the shared system and tool prefix (two fresh QA sessions each read 38,478 tokens on their first request, which is that prefix). A native fork's first request is measured against the last request its parent made before the fork (`PromptCacheInheritance`), because the fork inherits that context and reads it from the cache. A fork started on another model inherits nothing, because a cache belongs to one model, so its first request is a fresh session's. The parent's entry stays warm, and the fork's writes do not evict it. A miss (`isAvoidablePromptCacheMiss`) is a request that came after cached context and was not a hit. A fresh session's first request is neither a hit nor a miss, and the snapshot and chart show it as a neutral first write. The first request after a compaction (`afterCompaction`), at any time, is left out of every count and chart, because the compacted context was never cached; the compaction marks the chart instead. A later user prompt is a miss like any other when the cache had expired. The snapshot carries three things: the latest `PROMPT_CACHE_HISTORY_LIMIT` (24) requests for the pill's bars, the latest compactions, and `promptCache.totals` (requests that had a cache to hit, hits and misses over the whole session, seeded from the window on records written before totals existed). Before the journal it held 60 requests, which was also the only record of the session; that many bars made the popover too large to read, and 60 was still a window, not the session. The whole session now lives in an append-only JSONL journal per agent under `$PASEO_HOME/prompt-cache/` (`agent/prompt-cache-journal.ts`), seeded from the snapshot window the first time an existing agent writes. Session insights read it on the host, see [session-insights](#session-insights); money figures and the warm-up rows in the chat still fetch it whole with `agent.prompt_cache.history.request`, gated on `server_info.features.promptCacheInsights`. Each entry records the `model` the request ran on and its `writeTtl` (optional, absent on older entries), so a Haiku compaction or a window change is priced as what it was. Deleting an agent deletes its journal; archiving keeps it.
- **What it costs.** `@getpaseo/protocol/claude-pricing` prices requests at Anthropic API list prices, for the app and the daemon alike: reads at the model's cache-read share (0.05× on Opus and Sonnet 5.5 and 5.6, 0.025× on Fable 5.1 and 5.2, 0.1× elsewhere), writes at 1.25× (5m) or 2× (1h), and Haiku 5.5's higher tier past 100k. Only input is priced, because the journal records no output, and only the main thread, so every figure is labelled an API-price estimate; a subscription or gateway bills differently. The insights dialog splits that cost between warm-ups and work and tallies what warm-up bought: an idle stretch (a run of warm-ups) is kept when the request after it read the cache, credited with the write it avoided less its read, and lapsed when the request after it missed or none came within the window. A warm-up reads the context at 0.05× on Opus 5.5 against a 1.25× rewrite, so one avoided 5m miss pays for 25 warm-ups. The client setting Settings → Chat → Claude prompt cache → "Show cost estimates" (`promptCacheMoneyStats`, off by default) adds ≈ $ figures in four more places (`prompt-cache/money-stats.ts`): under the popover's warm-up cap, what one warm-up costs, what the rest of the cap costs and what a rewrite would cost; after each turn's "Worked for", the input cost of that turn's own requests; on each "Cache warmed ×N" line, the cost of its warm-ups; in the composer, while there is text, before the context-window icon, what sending it costs (the context as the cache finds it, a read while warm and a full write otherwise, plus the prompt at about four characters a token written at the current TTL's price, in the warning colour when the cache is cold). The insights dialog adds the effective input rate: all input spend, warm-ups included, per million input tokens of the requests that were not warm-ups. The turn and warm-up figures read the whole journal once per open chat (`PromptCacheMoneyProvider`), because the snapshot's 24 requests would price an older turn as free. They show only for a first-party Claude model that `claude-pricing` knows: a CLIProxyAPI slug or `-dd-` id has no Claude price table, only the gateway's pass-through cost fields. They are off by default because they are API list-price estimates that a subscription does not pay. The context window popover prices the next message from the last request (`prompt-cache/next-message-cost.ts`): a read while the cache is warm and a full write once it expired. The stored agent record keeps `lastUsage`, so an agent that is not loaded (process stopped, daemon restarted) still reports its context; it was dropped on unload, and the popover read "No context data" exactly when deciding whether to resume. The context window tooltip's Session cost is Claude Code's `total_cost_usd` plus `warmUpCostUsd`, and says how much of it was warm-ups; the insights dialog shows both figures beside its input estimate and names the second "fork warm-ups", saying that Claude Code's figure already holds the warm-ups sent as turns. Its cost split prices every warm-up of both kinds from the journal, so up to v0.15.920 the split's "Warm-ups $2.05" (the PA session's 13 ping warm-ups) and the line's "warm-ups ≈ $0.30" (its fork warm-ups from before the host went back to v1) read as one figure that disagreed with itself. The dialog's request and compaction lists date their times once they cross a day, since a 10-day session listed newest first read 08:20, 04:18, 02:58 as unsorted. Claude Code never counts a fork warm-up (v2): each runs in a throwaway fork whose result Paseo read only for its cache sample. A ping warm-up (v1, the default) is a turn of the session, so Claude Code already counts it and `warmUpCostUsd` stays unset. The fork's own cost is priced from its result's `usage`, which counts only that process, because its `total_cost_usd` restores the session's running total and adds to it (measured on Claude Code 2.1.316 with Haiku 5.5). Claude Code keeps that running total as `cost-state` lines in the session's transcript and restores only the lines of the session id it resumes. A resume of the same session continues it. A conversation rewind or a fresh session moves the agent to a new session id, whose total starts at zero, so `ClaudeAgentSession` carries what the sessions it left cost (`earlierSessionsCostUsd` in the persistence metadata) and adds it to every reported total. Up to v0.15.920 nothing carried it: the PA session's two rewinds (19 and 23 November) took its reported cost from $1,378 to $7. Each process writes its `cost-state` when it exits, and the last line wins. Two Claude processes on one session therefore lose cost: the one that did no work writes the total it restored at launch, and the next resume restores that. `ensureQuery` is single-flight for this reason. It awaited history and options before it set the query, so the app's command list and a turn arriving together after a resume each started a process, and the overwritten one idled until the daemon stopped. The PA's transcript shows four such stale writes, $484 in all, each with the same `totalDuration` as the real write before it. `warmUpCostUsd` persists on the agent record and starts at zero for agents warmed before it existed. A per-request `usage_updated` merges into `lastUsage` instead of replacing it; replacing dropped the cost, so the tooltip lost Session cost for the whole of every running turn.
- **Misses beside the countdown.** The session's miss count shows in red after a middle dot, in the composer pill (a `tone: "danger"` segment) and on the sidebar workspace row. The count is shown only above zero, so a session with no misses has no red number. The row shows it even with no warm-up armed, because a miss is worth seeing whether or not warm-up is on. The pill, popover and insights work with warm-up off, since requests are recorded either way. The red count is misses since the user last cleared it: the popover's "Clear count" button, an outline `<Button>` on the miss count's own row, and Host settings' "Clear miss counts" (every Claude agent of the host) send `agent.prompt_cache.clear_misses.request`, gated on `server_info.features.promptCacheClearMisses`, and the daemon stores the session's miss total at that moment as `promptCache.missesCleared` (`visiblePromptCacheMisses`). Insights keep reading the full totals and journal, so a clear hides nothing from them. It exists because misses earned under one setup, such as v2 fork warm-ups before their routing fix, kept every row red after the cause was gone.
- **Compacting at the idle cap.** When warm-up reaches its cap, the cache used to expire. With compaction on, the watchdog sends `/compact` at the time the next ping would have gone, while the cache is still warm, so the compaction reads the context at the cache price. Every compaction then pauses warm-up until the agent's next request of its own: the idle cap's, a `/compact` you send, and Claude Code's own (`lastTurnWasCompaction`: `lastActivityAt` is not past the latest compaction, plus an in-memory flag for the idle cap's turn before its compaction lands). Nothing has written the compacted context to the cache yet, so a warm-up would pay that first write itself and then keep a small, cheap context warm. Until v0.22.902 only the idle cap's compaction paused it: that covered the case the watchdog created, but after a manual `/compact` it warmed a cold session. Warm-up stays on, the count stays at the cap, and the user's next message resets the count and resumes warm-up; the popover reads "Paused after compacting · resumes on your next message" and the pill `paused · m:ss`. Up to v0.15.901 the compaction turned warm-up off (`cache_warm: false`). That was the simple way to stop warm-up re-keeping a context it had just shrunk, while the compaction was the only thing that cared; in use it left every compacted agent with warm-up off until the user found the switch and turned it back on. It compacts only when the latest request read at least the size the user chose: the agent's own (`featureValues.cache_auto_compact_min_tokens`, a slider under the cap slider), else the host's (`daemon.cacheAutoCompactMinTokens`), else `CACHE_AUTO_COMPACT_MIN_CONTEXT_TOKENS` (200k, which was the fixed size up to v0.22.904). A new Claude Code session starts near 60k, so compacting a smaller context saves little and loses its detail. Below that, or with a question pending, the cache expires as before. The compaction goes out as a warm-up turn, so it raises no attention, but it does not count as a ping. The host setting `daemon.cacheAutoCompact` (Host settings, "Compact at the warm-up cap", off by default) is the default; the popover's Compact at cap switch stores the agent's own choice in `featureValues.cache_auto_compact`, which `AgentManager.setAgentFeature` keeps daemon-side because the Claude provider never sees it. Under the switch the popover names the host default and, when the agent's choice differs, offers Make default, which writes that choice to the host setting. Warm-up and Compact at cap are switch rows (the label, then what the setting does now); they were buttons labelled with the state a press would set ("Warm-up off", "Let it expire"), which read as actions rather than settings. The snapshot carries that explicit choice as `cacheAutoCompact`, and the app resolves it against the host config. The compaction is recorded from the provider's `compaction` timeline item, with `atIdleCap` when it ran inside a warm-up turn. Before the `/compact` is sent, Paseo pauses every schedule whose target is the agent (`create_heartbeat` creates one, so heartbeats are included), and a pause that fails stops the compaction. A warm-up turn is never captured by shutdown auto-resume, so a restart cannot send a resume prompt into it. Claude's own cron and wake-up timers (`CronCreate`, `ScheduleWakeup`) run inside the Claude process, so pausing schedules cannot reach them; the process stops when the compacted cache expires (next bullet).
- **Stopping at expiry.** Once a Claude agent's cache expires (a 5m or 1h Cache window, so the expiry is known; `resolvePromptCacheExpiresAtMs`), nothing automatic may wake it, because the wake-up writes the whole context again at full price. The idle-runtime sweep stops its process at the next minute's check (`cacheExpiresAt` on `RuntimeCleanupCandidate`), even with `agents.idleRuntimeCleanup` off, because Claude's own timers, `/loop` and task notifications run inside that process and only stopping it silences them. An agent heartbeat or schedule run skips it with "Skipped: the agent's prompt cache has expired" (`shouldSkipWakeForExpiredCache`). Restart recovery resumes it when the stop interrupted its turn (`restart-recovery-policy`). The host setting `daemon.cacheExpiryStop` (Host settings, "When a cache expires") picks the policy: `when-idle` (default, "Keep tasks") keeps a process whose background task still runs, so no work is killed, and that task's notification can still wake it cold; `always` ("Stop all") stops it anyway; `off` leaves processes running and wakes allowed. Messages from other agents are still delivered, because dropping them would lose hand-offs. A child agent's finish report follows `daemon.childReportExpiredCache` (next bullet), which by default delivers it too. The app does not show whether the process runs: until v0.22.902 a dot before the model selector was green while it ran and hollow while it did not, and the Next message section said when it had stopped. Both explained these stops when they were new, but the next message starts the process by itself, so there is nothing to act on, and the user asked for the indicator to go. The snapshot still carries `runtimeActive` for older apps.
- **Child reports to an expired orchestrator.** A child's finish report is a prompt, so it wakes an orchestrator whose cache has expired and writes its whole context again. The host setting `daemon.childReportExpiredCache` (Host settings, "When a child reports to an expired orchestrator", gated on `server_info.features.childReportExpiredCache`) picks what happens. `wake` (default) delivers it, as before the setting existed. `hold` keeps the report while the orchestrator is idle with an expired cache and delivers it into its next turn (`agent/child-report-hold.ts`, read by finish subscriptions before each delivery), so the report itself never wakes it. A pending report normally keeps its caller's process resident; under `hold` it does not stop the cache-expired sweep (`pendingReportsKeepRuntime`), because a resident cold process lets Claude's own timers start an unattended turn the report would ride into. That next turn is then usually a person's message; a background task kept by `when-idle` can still wake it, and the report rides along at no extra cost. The intent stays durable, so a held report survives a restart, and an orchestrator archived while it waits gets nothing. `keep-warm` lifts the warm-up idle cap while the orchestrator has a pending finish subscription (`warmsPastCap`), so the report lands in a warm cache. It can cost a lot: a child that runs all night keeps a large context warm all night, one warm-up every 4 minutes on a 5m window, and the setting's hint says so. Once the report is delivered the subscription ends and the normal cap applies again.
- **Model switch confirmation.** Switching a first-party Claude agent's model while warm-up keeps a live cache asks first (`resolveModelSwitchGuard`, `composer/agent-controls/model-switch-confirm.tsx`), because a cache belongs to one model and the new one writes the whole context again. "Switch anyway" switches; "Fork on <model>" native-forks the whole conversation into a new tab on the chosen model (`agent.native_fork.request` with `model`, gated on `server_info.features.nativeForkModel`; a fork with no boundary starts from the latest reply), so this session keeps its cache; Cancel keeps the model. Effort changes do not ask, because they keep the cache.
- **Cold send confirmation.** A message to a first-party Claude agent other than Haiku whose cache has expired can ask first (`resolveColdSendGuard`, `prompt-cache/use-cold-send-guard.tsx`), by the client setting Settings → Chat → Claude prompt cache → "Ask to compact before sending". Smart, the default, asks only when the host can compact first, the context is at least "Never ask below" (200k by default) and compacting saves at least a third of the cost: `estimateColdSendCost` weighs writing the whole context on the agent's model against writing it on Haiku 5.5, Haiku's summary, and writing the compacted context, taken as the 92k median of 1,086 compactions on one host. A model with no known price is not asked about. Always asks at every expired cache, as every message did up to v0.22.904, which asked about contexts too small to gain from it. Off never asks. "Send anyway" sends. "Compact on Haiku 5.5, then send" sends the message with `compactFirst` (gated on `server_info.features.compactThenSend`): the daemon admits it as queued, switches the agent to Haiku 5.5 at max effort, runs `/compact`, restores the agent's own model and thinking, each tried even if the other fails, then sends the message (`agent/compact-with-model.ts`), so Haiku re-reads the full context at a fraction of the price and the agent's own model writes only the summary. The message goes out only once a compaction is recorded: one that fails, stops on a permission request, is cancelled or runs past 10 minutes leaves it unsent with an error, because sending would pay the full write the user chose to avoid. The press decides again whether to compact, so a cache made live while the dialog was open is sent without compacting. Slash commands send without asking, and so does a message right after a compaction, the user's `/compact` or the idle cap's (`lastTurnWasCompaction`: nothing of the agent's own ran after its latest compaction), because that message writes only the summary and there is nothing left to save.
- **Where it shows.** Host settings list the cache settings (warm-up method, child warm-up, compaction at the cap, expiry, child reports) in their own "Claude Code prompt cache" section below Agents, because they apply to Claude Code agents only; in the Agents section they read as settings for every provider. The composer pill and its popover show live countdowns as `m:ss` (a cache window never passes 60 minutes); the idle cap's covered span keeps the quota style (`11h36m`). The pill's countdown and the sidebar row's both blink, alternating the warning colour each second, once warm-up will stop covering the cache within the client setting Settings → Chat → Claude prompt cache → "Warn before the warm-up cap" (10, 20 or 30 minutes, default 10, `promptCacheCapWarningMinutes` in the app's settings storage); under reduced motion they hold the warning colour instead. One hook owns that rule for both (`useCountdownFlash`, `prompt-cache/countdown-urgency.ts`), so the sidebar shows which workspace's cache is about to go without opening it. The time it compares is `coverEndsInMs`: the remaining warm-ups at one interval each, then a full window. It blinks rather than adding text, because the pill and the row are single lines already holding the countdown. The warning colour belongs to the countdown and the popover's cap bar only: the "Cap per idle stretch" slider fills its steps with `accent`, the Warm-up switch's on colour, because in the warning colour it read as a second countdown. The sidebar workspace row shows a flame and a countdown beside the heartbeat while the workspace's active agent has a warm-up armed (warm-up on, idle, under the cap, cache still warm), and once the cap is spent it counts down to the cache expiring, as the pill's `capped · m:ss` does, because that is the stretch the blink warns about; the row showed nothing after the cap up to v0.15.907, so the most urgent workspace was the one with no countdown. With nothing counting down it shows only the miss count, and nothing when there were no misses. The display menu's "Warm cache only" (`warmCacheOnly` in the sidebar view store, beside "Show background") keeps the workspaces where any unarchived Claude agent's last request is still inside its cache window (`prompt-cache/warm-cache-workspaces.ts`, on the hook in `workspace-deadlines/` that the [Cooldown only](#rate-limit-cooldown-auto-resume) filter shares), on every host and on phones, which share the sidebar. The official display-menu specs (`sidebar-mobile-menu-sheets.spec.ts`, `sidebar-project-filter.spec.ts`) list the row after "Show background". It reads the agent snapshot the client already has, so it needs no daemon field or feature gate. It re-reads the set when the soonest cache expires instead of ticking each second, and the filter-empty card's Clear turns it off with the other filters. While it is on, a row with no warm-up countdown (warm-up off, a turn running, a question pending) counts down to the cache expiring instead, so every row it keeps says how long it stays warm. In the chat, each idle stretch's warm-ups are one line under the row they followed, "Cache warmed ×6 · 12:04–12:24", whose count grows as warm-ups land (`prompt-cache/warm-up-stretches.ts`). A fork warm-up has no row of its own, so the app places it by time, from the snapshot's latest requests and, when `totalWarmPings` says the snapshot misses some, from the journal read once per open chat (`use-warm-up-times.ts`). A warm-up sent as a turn is its own prompt and reply rows; those render nothing, nor does the turn footer the latest of them would host (`isWarmPingTurnHost`), and they count towards the same line, and the larger of the two counts wins so one warm-up is never counted twice. The chat showed one "Cache warmed up" line per ping turn until warm-ups moved to forks left nothing to show, and counting repeated lines by hand was the complaint that brought the counted line.
- **Choosing at creation.** A new workspace or agent, and a schedule's create and edit form, set the Cache window and Cache warm-up up front. The draft composer sends its chosen feature values to `list_provider_features_request` (`use-draft-agent-features.ts`), because Claude lists `cache_warm` only for a 5m or 1h window; without them the daemon saw Auto and the warm-up toggle never appeared in a draft. The schedule form shows both fields for first-party Claude models (`schedules/schedule-prompt-cache.ts`), starts a new schedule from the window last chosen in the composer, and stores the warm-up as an explicit value so a run does not follow a default that later changes. Editing replaces the schedule's `featureValues` through `newAgentConfig.featureValues`, gated on `server_info.features.scheduleFeatureValues`, because an older daemon strips the field and the edit would be lost silently.
- **Cache window confirmation.** Changing the Cache window asks first only while a live cache has time left. `liveCacheRemainingMs` in `prompt-cache/cache-window-change.ts` decides what counts as live. The dialog in `composer/agent-controls/cache-window-confirm.tsx` shows the live countdown, read from the cache clock each second, and switches to an expired message if the cache runs out while it is open. Cancel leaves the window unchanged. A pending change applies only to the agent it was asked for, and switching agents cancels it (`pendingChangeForAgent`). With no live cache, the change applies at once. A profile apply that sets the window skips the dialog, because the profile is an explicit choice of the whole agent config, so its window applies as written. The dialog says that changing the window may drop the cache, so the next request may write it again. The TTL takes effect when the Claude process starts (`CLAUDE_CODE_PROMPT_CACHE_TTL`), so a change also restarts the process. Samples disagree. A switch from `5m` to `1h` missed while the cache was warm, once. A session reopened at an unchanged `1h` hit the cache, so the restart alone did not miss. A second switch from `5m` to `1h` left the observed TTL at `5m`, so no `1h` write was seen, and the popover could not be read to tell a hit from a write. The `1h` to `5m` direction is untested. The [prompt caching page](https://platform.claude.com/docs/en/build-with-claude/prompt-caching.md) lists no TTL change among its invalidators, so the copy says may, not always. The Cache window icon takes the warning color while the cache is live (`composer/agent-controls/cache-window-live.tsx`). The options read `Auto`, `5m`, and `1h`, and both TTL features use their label as the tooltip (`providers/claude/feature-definitions.ts`).
- **Defaults.** A new first-party Claude agent starts with a 1h Cache window (`CLAUDE_NEW_AGENT_PROMPT_CACHE_TTL`, applied in `AgentManager.createAgent` and shown by the draft's `listFeatures`); Auto stays one click away. It was Auto, which left the countdown, warm-up and the expiry guards without a known expiry; an explicit window teaches the choice. Agents created before keep their stored window, and an internal agent or a native fork keeps its own. A 5m window turns warm-up on unless `cache_warm` says otherwise; 1h starts off. Orchestrator-spawned children get `cache_warm: false` stamped when the host setting `daemon.cacheWarmSubagents` (Host settings, "Cache warm-up for child agents") is off.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/providers/claude/agent.cache-warm-fork.local.e2e.test.ts --bail=1
npx vitest run packages/server/src/server/agent/agent-cache-warm.test.ts --config packages/server/vitest.config.ts --bail=1
npx vitest run packages/server/src/server/agent/timeline-prompt-index.test.ts --config packages/server/vitest.config.ts --bail=1
npx vitest run packages/protocol/src/agent-cache-warm.test.ts --bail=1
npm test --workspace=@getpaseo/app -- src/prompt-cache/warm-up-stretches.test.ts --bail=1
npx vitest run packages/server/src/server/agent/providers/claude/agent.test.ts -t "cache_warm feature|relaunches the query|per-request|foreground Bash cap|TTL a cache write|throwaway fork|keeps other custom headers" --config packages/server/vitest.config.ts --bail=1
npx vitest run packages/server/src/server/agent/agent-manager.test.ts -t "cache|closed question" --config packages/server/vitest.config.ts --bail=1
npx vitest run packages/server/src/server/agent/create-agent/create.test.ts -t "cache_warm" --config packages/server/vitest.config.ts --bail=1
npm --prefix packages/app run test -- src/composer/agent-controls/utils.test.ts src/composer/agent-controls/cache-window-confirm.test.tsx src/composer/agent-controls/cache-window-live.test.tsx src/prompt-cache/cache-window-change.test.ts
npm --prefix packages/app run test -- src/usage/format.test.ts
npm --prefix packages/app run test -- src/prompt-cache/use-workspace-cache-warm.test.ts src/components/sidebar/workspace-meta-row/meta-items.test.ts
npm --prefix packages/app run test -- src/prompt-cache/use-prompt-cache.test.ts
npm --prefix packages/app run test -- src/prompt-cache/prompt-cache-pill.test.tsx src/prompt-cache/prompt-cache-history.test.ts
npm --prefix packages/app run test -- src/prompt-cache/prompt-cache-pill.test.tsx -t "blinks the countdown|clears the miss count from a button"
npm --prefix packages/app run test -- src/prompt-cache/use-workspace-cache-warm.test.ts -t "pill's rule|cache expiring once the cap"
grep -q "backgroundColor: theme.colors.accent" packages/app/src/prompt-cache/warm-up-cap-slider.tsx
npx vitest run packages/server/src/server/agent/agent-manager.test.ts -t "setAgentFeature notifies" --config packages/server/vitest.config.ts --bail=1
npx vitest run packages/server/src/server/agent/prompt-cache-journal.test.ts --config packages/server/vitest.config.ts --bail=1
npm --prefix packages/app run test -- src/hooks/use-draft-agent-features.test.tsx src/schedules/schedule-prompt-cache.test.ts
npm --prefix packages/app run test -- src/schedules/schedule-form-model.test.ts -t "prompt cache"
npx vitest run packages/server/src/server/schedule/service.test.ts -t "feature values" --config packages/server/vitest.config.ts --bail=1
grep -q "CLAUDE_CACHE_WARM_FEATURE_ID" packages/server/src/server/agent/providers/claude/feature-definitions.ts
grep -q "CACHE_WARM_FEATURE_ID" packages/app/src/agent-controls/policy.ts
npx vitest run packages/server/src/server/agent/providers/claude/agent.test.ts -t "throwaway fork|orphaned background tasks|nothing to warm|warm-up ping|effort change breaks|idle-cap compaction" --config packages/server/vitest.config.ts --bail=1
npx vitest run packages/server/src/server/agent/providers/claude/models.test.ts -t "resolveClaudeWarmUpRequestSettings" --config packages/server/vitest.config.ts --bail=1
npx vitest run packages/server/src/server/agent/child-report-hold.test.ts --config packages/server/vitest.config.ts --bail=1
npx vitest run packages/server/src/server/agent/agent-manager.test.ts -t "red miss count" --config packages/server/vitest.config.ts --bail=1
npx vitest run packages/protocol/src/agent-cache-warm.test.ts -t "since the user cleared" --bail=1
npx vitest run packages/server/src/server/agent/agent-cache-warm.test.ts -t "ping turn under v1" --config packages/server/vitest.config.ts --bail=1
npx vitest run packages/server/src/server/agent/agent-cache-warm.test.ts -t "pending permission|child agent's permission|could not approve" --config packages/server/vitest.config.ts --bail=1
npm --prefix packages/app run test -- src/prompt-cache/closed-permission-banner.test.tsx
npx vitest run packages/protocol/src/agent-cache-warm.test.ts -t "fork warm-up" --bail=1
npx vitest run packages/server/src/server/agent/agent-cache-warm.test.ts -t "fork missed the cache" --config packages/server/vitest.config.ts --bail=1
npx vitest run packages/server/src/server/websocket-server.notifications.test.ts -t "warm-up missed the cache" --config packages/server/vitest.config.ts --bail=1
npm --prefix packages/app run test -- src/prompt-cache/prompt-cache-pill.test.tsx src/prompt-cache/prompt-cache-explorer.test.ts -t "warm-up missed the cache|warm-up that missed"
npx vitest run packages/protocol/src/agent-cache-warm.test.ts -t "no prompt cache|latest request that had a prompt cache|begun without a prompt cache" --bail=1
npm --prefix packages/app run test -- src/prompt-cache/prompt-cache-history.test.ts -t "requests with no prompt cache"
grep -q "hasNoPromptCache(sample)" packages/server/src/server/agent/agent-manager.ts
grep -q "host-page-cache-warm-mode-card" packages/app/src/screens/settings/host-page.tsx
npx vitest run packages/server/src/server/agent/agent-subscriptions/agent-subscriptions.test.ts -t "held report|holds a finished" --config packages/server/vitest.config.ts --bail=1
grep -q "host-page-claude-cache-section" packages/app/src/screens/settings/host-page.tsx
npx vitest run packages/server/src/server/agent/idle-runtime-cleanup/idle-runtime-cleanup.test.ts --config packages/server/vitest.config.ts --bail=1
npx vitest run packages/server/src/server/schedule/service.test.ts -t "prompt cache has expired" --config packages/server/vitest.config.ts --bail=1
npx vitest run packages/server/src/server/agent/restart-recovery/eligibility.test.ts -t "five-minute prompt cache has expired" --config packages/server/vitest.config.ts --bail=1
grep -q 'then(() => cacheWarmManager.bootstrap())' packages/server/src/server/bootstrap.ts
npx vitest run packages/server/src/server/agent/agent-manager.test.ts -t "another model as a fresh session|compacts on another model|original model is rejected|compaction that never ran|fork warm-up" --config packages/server/vitest.config.ts --bail=1
npm --prefix packages/app run test -- src/prompt-cache/cache-guards.test.ts
grep -q "withNewAgentPromptCacheTtl" packages/server/src/server/agent/agent-manager.ts
! grep -rq "runtimeActive" packages/app/src
grep -q "useColdSendGuard" packages/app/src/composer/index.tsx
npm --prefix packages/app run test -- src/prompt-cache/money-stats.test.ts
npx vitest run packages/server/src/server/agent/session-insights --config packages/server/vitest.config.ts --bail=1
npm --prefix packages/app run test -- src/prompt-cache/prompt-cache-cost.test.ts src/prompt-cache/next-message-cost.test.ts src/prompt-cache/prompt-cache-explorer.test.ts src/prompt-cache/use-prompt-cache-auto-compact.test.ts
npm --prefix packages/app run test -- src/prompt-cache/warm-cache-workspaces.test.ts
npm --prefix packages/app run test -- src/prompt-cache/use-workspace-cache-warm.test.ts src/stores/sidebar-view-store.test.ts -t "warm-cache filter"
grep -q "clearWarmCacheOnly()" packages/app/src/components/sidebar/empty-states.tsx
grep -q "warmCache.keys.has(key)" packages/app/src/components/sidebar/workspaces/internal/model-provider.tsx
grep -q '"Warm cache only",' packages/app/e2e/browser/sidebar-mobile-menu-sheets.spec.ts
grep -q '"Warm cache only",' packages/app/e2e/browser/sidebar-project-filter.spec.ts
npx vitest run packages/server/src/server/agent/agent-projections.test.ts -t "context usage of an agent whose process stopped" --config packages/server/vitest.config.ts --bail=1
grep -q "NextMessageCostSection" packages/app/src/components/context-window-details.tsx
npx vitest run packages/protocol/src/claude-pricing.test.ts --bail=1
npx vitest run packages/server/src/server/agent/agent-manager.test.ts -t "own cost" --config packages/server/vitest.config.ts --bail=1
npx vitest run packages/server/src/server/agent/providers/claude/agent.test.ts -t "starts one Claude process|cost of the Claude sessions" --config packages/server/vitest.config.ts --bail=1
npm --prefix packages/app run test -- src/prompt-cache/prompt-cache-cost.test.ts
npx vitest run packages/server/src/server/agent/providers/claude/settings-argv.test.ts --config packages/server/vitest.config.ts --bail=1
```

## warm-up-stop-always-journaled

**every expired cache has a journaled reason**

A stop used to be journaled only while the cache was still warm. A 5m warm-up starts a minute before the expiry and a fork may run for two, so during a gateway outage on 28 December 2026 a fork failed after the expiry and its reason was dropped. A busy agent, a closed one, warm-up that was already off and a daemon that was down left no reason either.

- A warm-up or an account check that outlives the cache still journals its reason for the stretch it started in (`recordStop` takes that stretch).
- `AgentCacheWarmManager.watchExpiry` arms a timer at each stretch's expiry. If nothing was journaled by then, `explainExpiry` says why: `off`, `busy`, `closed`, `compacted`, `miss-limit`, `capped` or `late`. It waits for a warm-up that is still running, from its account check on, which then gives its own reason. It survives `cancel`, because a closed agent's cache expires too.
- No timer runs while the daemon is down, so the first request that misses afterwards journals `restart` (or `off`), dated at the expiry. A stretch that began before the daemon started may already have a reason from the one before; `unlessStoppedSince` keeps that one on every path, because insights show the latest stop in a gap.

An older app shows a reason it does not know with its generic wording.

```bash
npx vitest run packages/server/src/server/agent/agent-cache-warm.test.ts -t "why the warm-up left the cache to expire" --config packages/server/vitest.config.ts --bail=1
npx vitest run packages/server/src/server/agent/prompt-cache-journal.test.ts -t "earlier daemon" --config packages/server/vitest.config.ts --bail=1
```

## github-repo-tests-opt-in

**tests create GitHub repositories only when asked to**

Several end-to-end tests create private `paseotmp-…` repositories on whichever account `gh` is signed in to, and upstream runs them whenever it is signed in. Agents run single specs on a developer's machine, so the repositories appeared on the user's account, and a run that was killed left them behind. They now need `PASEO_GITHUB_REPO_E2E=1`. Both repository helpers throw without it, so a new test cannot skip the check.

```bash
npx vitest run packages/server/src/server/test-utils/temp-github-repo.test.ts --config packages/server/vitest.config.ts --bail=1
grep -q "if (!GITHUB_REPO_TESTS_ENABLED) return false;" packages/app/e2e/support/helpers/github-fixtures.ts
```

## cache-miss-limit

**an agent that keeps missing its prompt cache is stopped until the user clears it**

From 20 to 26 December 2026 about 1,700 avoidable misses on one host rewrote 801M tokens, 570M of them after the session's tenth miss: agents nobody watched went on missing for hours. The host setting `daemon.cacheMissLimitEnabled` (on by default) with `daemon.cacheMissLimit` (10) ends that. The request that takes an agent's misses above the limit blocks it (`AgentManager.applyMissLimit`), and `CacheMissLimit` (`agent/cache-miss-limit.ts`) stops the running turn, sends one `/compact` while that last miss has the cache warm, and closes the process, background tasks included. A compaction that fails changes nothing about the block.

- **The block is one field, `promptCache.missBlock`, saved with the agent,** so a daemon restart keeps it. `AgentManager.assertMayRequest` refuses at the calls that make a provider send something: a turn start, a steer, an out-of-band command, a warm-up fork, a native fork and a side question. That is one place, so a new caller cannot forget it. Senders ask `assertAcceptsPrompts` earlier, before a message is saved, an archived agent is brought back or a stored one is loaded; it only makes the refusal cheaper. The compaction itself passes with the run option `missLimitCompaction`.
- **Who hears what.** A person's or an agent's message is refused with `AgentCacheMissBlockedError`, which tells an agent not to retry; the app gets `errorCode: "cache_miss_limit"` and keeps the text in the composer. A finish notification or a PR update is saved and held like after a Stop, so it is neither lost nor retried, and goes out with the user's next message after the Clear. Heartbeats record a skipped run, a restart does not resume the agent, and a rate-limit resume gives up. A subscribed parent gets one "was blocked" notice; the compaction is a warm-up turn, so it sends no second one.
- **Only Clear lifts it:** the banner in the chat, the pill's "Clear count" and Host settings' "Clear all", all `agent.prompt_cache.clear_misses`. The count then starts from zero. Changing the limit or switching it off stops new blocks and leaves existing ones, because those settings can also be changed through `config.json`. No MCP tool and no CLI command clears it, and an agent's own token opens only the MCP tools, never the client socket. What remains: an agent that can run a shell as the user can write its own client for a daemon with no password, or edit the daemon's files. This stops runaway cost, not a hostile agent.
- **Attention stays while it is blocked.** `clearAgentAttention` ignores a blocked agent, so every list shows it, on older apps too. A subagent row shows the same red miss count as a workspace row, reads as failed, and is left out of "Archive finished".
- **Agents older than the limit start at the misses they already have** (`missLimitBase`), so updating the host blocks nobody for its past. It also covers the GPT and Gemini requests that daemons up to v0.15.911 counted as misses; a request with no prompt cache has never counted since.
- **A finished answer no longer ends the next Claude turn.** The miss is seen at `message_start`, so the interrupt can land after a short answer is already complete. That turn then ends in a success result, which arrives after `/compact` was queued and used to be taken for its end; the process closed before the compaction ran. `shouldSuppressStaleResult` now drops a success result too while Claude Code holds a prompt it has not started, on versions that announce starts (`command_lifecycle`). The same happened to any message sent just as a turn finished.
- **`update_agent` tells orchestrators to leave warm-up on.** The misses came mostly from 5m agents whose orchestrator had switched `cache_warm` off to save pings and then kept prompting them. A compaction already pauses warm-up until the next message, so the switch saves nothing. The switch stays an explicit choice: a later message does not turn it back on.

```bash
npx vitest run packages/server/src/server/agent/cache-miss-limit.test.ts --config packages/server/vitest.config.ts --bail=1
npx vitest run packages/server/src/server/agent/cache-miss-limit.local.e2e.test.ts --config packages/server/vitest.config.ts --bail=1
npx vitest run packages/server/src/server/agent/providers/claude/agent.test.ts -t "finished answer of an interrupted turn" --config packages/server/vitest.config.ts --bail=1
npx vitest run packages/server/src/server/agent/agent-subscriptions/integration.test.ts -t "cache miss limit stopped its child" --config packages/server/vitest.config.ts --bail=1
npx vitest run packages/server/src/server/agent/agent-cache-warm.test.ts -t "compacts at the cap from|cache miss limit blocked" --config packages/server/vitest.config.ts --bail=1
npx vitest run packages/server/src/server/schedule/service.test.ts -t "cache miss limit blocked" --config packages/server/vitest.config.ts --bail=1
npm --prefix packages/app run test -- src/prompt-cache/cache-miss-limit-banner.test.tsx
npm --prefix packages/app run test -- src/subagents/select.test.ts src/subagents/track-presentation.test.ts -t "misses since the user cleared|cache miss limit stopped"
npm --prefix packages/app run test -- src/prompt-cache/cache-guards.test.ts src/prompt-cache/use-prompt-cache-auto-compact.test.ts
grep -q "CacheMissLimitBanner" packages/app/src/agent-stream/view.tsx
grep -q "CacheMissLimitCard" packages/app/src/screens/settings/host-page.tsx
grep -q "CACHE_WARM_GUIDANCE" packages/server/src/server/agent/tools/paseo-tools.ts
```

## short-history-autoload

**open on rows that render, not on hidden warm-ups**

The history window and pagination count rows, and a v1 cache warm-up is two rows that render nothing: the ping and its "ok" (`isWarmPingRow`). Upstream mounts the newest 20 items, so an agent left idle with warm-up on opened on its last ten warm-ups and showed an empty chat until the user scrolled up (8 November 2026, agents opened from Ready to review). `useStreamHistoryWindow` mounts the newest 20 rows that render (`findMountedWindowStart` with `countsRow: rendersStreamRow`), rounded out to whole turns as before. When everything loaded draws fewer than 20 rows and the daemon has older history, it fetches older pages without a gesture until the rows reach 20 or history ends. The daemon's tail page is 40 items, so two idle stretches of 12 warm-ups fill it. Each oldest row gets one request, so a page that adds nothing does not repeat. The replica cache and web virtualization keep counting items, because they bound storage and mounted DOM, not what the user sees. The mock provider answers the warm-up ping with "ok" so the real app can build these timelines. QA on the web app, mock agents with 10 warm-ups and with 12 + 1 turn + 12: before, both opened blank and unscrollable with no older-page request; after, they opened on 10 and 15 real turns, the second after one older page with no scroll.

```bash
npm --prefix packages/app run test -- src/agent-stream/use-stream-history-window.test.tsx -t "warm-ups|idle-cap compaction|history ends"
grep -q "isCacheWarmPrompt(promptToText(prompt))" packages/server/src/server/agent/providers/mock-load-test-agent.ts
```

## website-changelog-official-only

**the website changelog lists official releases only**

The fork records its own releases (`x.y.9NN`) in `CHANGELOG.md`, and its GitHub release notes come from there. v0.14.0's website renders that file, now with a Chinese translation beside it, and shows an untranslated notice for every release missing from `CHANGELOG.zh-CN.md`. Fork entries have no translation, so `packages/website/src/changelog.ts` drops `x.y.9NN` versions before rendering.

```bash
npx vitest run packages/website/src/changelog.test.ts --bail=1 -t "fork releases"
```

## autocomplete-popover-remeasure

**autocomplete popover measures again until its anchor is laid out**

A measurement that comes back empty, because the portal host is not registered yet or the anchor is not laid out, is taken again on the next frame. Upstream drops it, and nothing measures again until the anchor resizes, so a popover opened during a slow load stayed unmounted. The proof renders the popover with its first two measurements empty and expects it to mount without a resize.

```bash
npm test --workspace=@getpaseo/app -- src/components/ui/autocomplete-popover.test.tsx --bail=1
```

## git-fallback-test-waits-for-refresh

**the structural-fallback git test waits for the first refreshes to finish**

`workspace-git-service.test.ts` "$name takes the repository-wide structural fallback" released the fetch once both first refreshes had started. On a slow Windows runner one was still running; the fallback refresh joined that refresh's loop, which ran it only after a timer the test advances once, so it saw 3 snapshots instead of 4. The test now waits until no refresh is in flight before releasing the fetch, and its first snapshot takes 50 ms of real time, so the race happens on every run and without the wait all three cases fail with the CI error. The product is right: in real time that timer fires.

```bash
npx vitest run packages/server/src/server/workspace-git-service.test.ts -t "structural fallback" --config packages/server/vitest.config.ts --bail=1
grep -q "realSetTimeout(resolve, 50)" packages/server/src/server/workspace-git-service.test.ts
```

## ls-test-reserves-distinct-ports

**the ls CLI test reserves both of its ports at once**

Test 11 of `04-agent-ls` passes two `--host` selectors that must differ. Upstream took the second port from a fresh `getAvailablePort()` call after the first port was released, and the kernel can hand out the same port again: 2 of 20,000 back-to-back pairs did on a dev box. The CLI then sees one host and connects, and all three of the test's assertions fail. `getAvailablePorts(count)` keeps every port bound until the last one is, so the ports it returns always differ.

```bash
grep -q 'getAvailablePorts(2)' packages/cli/tests/04-agent-ls.test.ts
```

## zombie-after-exec

**the terminal-survival CLI test makes its zombie only after the shell has exec'd**

Test 8 of `45-daemon-terminals-survive` needs a zombie, a child whose parent never waits. Upstream ran `sleep 0 & echo $!; exec sleep 600`. When `sleep 0` exits before the shell reaches `exec`, which a busy machine allows, the shell reaps it and the test fails with "never became a zombie"; with a 0.3 s step injected before `exec`, dash and bash both reap it every time. The child now reads fd 3 and exits on its EOF, which the test sends only once `ps` shows the parent is `sleep`.

```bash
grep -q 'exec sleep 600 3<&-' packages/cli/tests/45-daemon-terminals-survive.test.ts
```

## no-to-sorted-in-app

**app and protocol code may not call `Array.prototype.toSorted`**

Hermes, the engine the iOS and Android app runs on, has no `toSorted` in the build this repo ships (React Native 0.86.3, Hermes `250829098.0.17`), so the call throws `undefined is not a function`. When an engine upgrade ships `toSorted`, the rule can go. `foldWarmUpStretches` called it in every agent view, which crashed opening any agent on Android in v0.14.905; web and desktop were unaffected, because browsers have it. Reproduced on the Android emulator on a clean Metro bundle: the `toSorted` line crashed, a sorted copy rendered. The fix sorts a copy (`[...rows].sort(...)`), and `paseo/no-to-sorted` in `scripts/oxlint/paseo-plugin.mjs`, on for `packages/app/src` and `packages/protocol/src` (Metro bundles protocol modules into the app), rejects the call with that fix in its message. The rule covers only `toSorted`, the one method seen missing; `toReversed` runs in the native chat path, so Hermes has that one.

```bash
node --test scripts/oxlint/paseo-plugin.test.mjs
grep -q '"paseo/no-to-sorted": "error"' .oxlintrc.json
! grep -rn "\.toSorted(" packages/app/src packages/protocol/src --include=*.ts --include=*.tsx
```

## platform-split-exports

**shared app code may only import names every platform variant of the module exports**

Metro resolves `foo.web.ts`, `foo.electron.ts`, `foo.ios.ts`, `foo.android.ts` and `foo.native.ts` ahead of `foo.ts`, but `tsc` checks only `foo.ts`. The background-task ring this fork added to the sidebar workspace row (`sidebar-background-heartbeat-indicators`) imported `useStatusRingRotation` from `@/components/status-ring/clock`, which only the native `clock.ts` exports. On web and desktop the import was `undefined`, so the app crashed ("useStatusRingRotation is not a function") whenever a workspace had a running background task, and kept crashing on Reload until the task ended. The row now renders official's `StatusRing` with the terminal glyph in its centre: `StatusRing` takes an optional `center` in both `index.tsx` and `index.web.tsx` and hands it to `StatusRingFrame`, so web turns the ring with the Web Animations timeline and native with the shared UI-thread clock, the same as every other ring.

`paseo/platform-split-exports` in `scripts/oxlint/platform-split-exports.mjs` resolves each local import the way each platform bundle would (Electron overlays `.electron` on web, per `packages/app/metro.config.cjs`; tests resolve web, per `packages/app/vitest.config.ts`), follows re-exports per platform, and reports a value one platform's module exports and another's does not. On `packages/app/src` it found only this import.

```bash
npm test --workspace=@getpaseo/app -- --project=browser src/components/sidebar/sidebar-workspace-row-content.browser.test.tsx --bail=1
node --test scripts/oxlint/paseo-plugin.test.mjs
grep -q '"paseo/platform-split-exports": "error"' .oxlintrc.json
```

## relay-e2e-local-upstream

**the relay e2e test serves through the local Durable Object, not the production upstream**

`packages/relay/wrangler.toml` sets `PASEO_RELAY_UPSTREAM` so the production worker forwards every request to the relay on Fly (official's cutover in `5ae53c7e5`). `src/e2e.test.ts` starts that worker with `wrangler dev`, so since the cutover the test exercised the remote relay, not the code in this repo. `paseo-relay-next.fly.dev` no longer resolves, so the worker answered nothing and the `quality` job failed on every run of `main` from 2026-11-02. The test now passes `--var PASEO_RELAY_UPSTREAM:` to clear the upstream, so the worker serves through `RelayDurableObject` as the test intends. Production config is unchanged.

```bash
grep -q '"PASEO_RELAY_UPSTREAM:"' packages/relay/src/e2e.test.ts
FORCE_RELAY_E2E=1 npx vitest run packages/relay/src/e2e.test.ts --root packages/relay --bail=1
```

## menu-measuring-surface-hidden

**on web an anchored menu stays hidden while it measures off-screen**

`AnchoredSurface` renders a menu at -9999 to measure its content, then remounts it at its placed position. A browser counts an off-screen element as visible, so `toBeVisible()` passed on the measuring copy and the next read hit a detached node: `sidebar-context-menu.spec.ts` failed attempt 1 with "Could not measure sidebar-project-context-menu-host…" on 3 of the 5 CI runs of `main` from 2026-11-03 to 2026-11-05, and on branches. The measuring copy now has `visibility: hidden` on web. `onLayout` still measures it, and nothing (test, screen reader, Tab) can find it before it is placed.

```bash
npm run test:browser --workspace=@getpaseo/app -- src/components/ui/menu/menu-overlay.browser.test.tsx -t "stays hidden while it measures" --bail=1
```

## e2e-dist-untransformed

**Playwright loads workspace `dist` without transforming it**

A worker's first test failed now and then with `SyntaxError: The requested module './…js' does not provide an export named '…'`, naming a different `packages/protocol` or `packages/client` dist module each time (8 of 328 cached CI job logs, 2026-10 to 2026-11-06). The cause is Playwright 1.58's transform cache. Its ESM `load` hook runs on Node's loader thread, where `isWorkerProcess()` is false, so workers write cache entries with a plain `writeFileSync`. When two workers start together, both compile the same `dist` files the seed client imports, and one can read the other's half-written entry. Truncating this checkout's cached `timeline-subscription/index.js` reproduces the CI error exactly. `playwright.config.ts` now lists `**/packages/*/dist/**` under `build.external`, so Node loads built JavaScript as it is and the cache is never consulted for it.

```bash
grep -q 'external: \["\*\*/packages/\*/dist/\*\*"\]' packages/app/playwright.config.ts
```

## workspace-archive-timeout-keeps-hidden

**A timed-out workspace archive does not put the workspace back in the list**

Archived workspaces came back in the sidebar and stayed there. The daemon writes the archived record within seconds, then keeps `archive_workspace_request` open while it refreshes git and removes the worktree; on a busy host that took 78 s to 6 min (daemon log, 2026-11-06), past the client's 60 s request timeout. Upstream then restored the row from its local snapshot. The daemon had already sent the removal on its sequenced update stream and does not send it again, so delta resyncs never removed the restored row, and the directory cache kept it across reloads. `archiveWorkspaceOptimistically` now restores only when the daemon answered with an error or the request never left the app. On a timeout or a connection lost after sending, it clears the pending mark and lets the daemon's updates decide: a failed archive re-sends the workspace when the daemon clears its archiving state.

```bash
npx vitest run --root packages/app src/workspace/workspace-archive.test.ts --bail=1 -t "keeps the workspace hidden"
```

## archive-workspace-client-timeout

**The client waits up to ten minutes for an archive reply**

`archive_workspace_request` replies after worktree teardown and directory removal. A worktree here holds 40,000 to 56,000 files, and on a busy host those requests ran 78 s to 6 min while the record itself was archived within 5 s (daemon log, 2026-11-06). The client's 60 s session RPC default then reported a successful archive as a failure. `DaemonClient.archiveWorkspace` now waits `ARCHIVE_WORKSPACE_TIMEOUT_MS` (10 min).

A first version replied as soon as the record was archived. That was dropped: callers of `archiveWorkspace` rely on the directory being gone when it resolves, including archive followed by restore, which would race the still-running removal (seven server e2e tests caught it).

```bash
cd packages/client && npx vitest run src/daemon-client.test.ts --bail=1 -t "waits ten minutes for an archive reply"
```

## degraded-poll-idle-ceiling

**Degraded polling of a workspace nobody uses backs off to ten minutes**

Upstream capped degraded polling at 60 s for every listed workspace. On a host with 116 listed worktrees, each too large for the Linux watcher cap, that is about two refreshes a second forever, almost all for worktrees untouched for days; fallback polling was 12% of 557,138 git commands in 13 h even though reconnect churn kept resetting it. A workspace outside the remote-poll set (not open in a client, no agent updated within six hours) now keeps doubling to a 10-minute ceiling, and entering the set restarts its poll at 5 s. The rule lives in [file-observation.md](file-observation.md).

```bash
cd packages/server && npx vitest run src/server/workspace-git-service.observation.test.ts --bail=1 -t "outside the remote-poll set backs off to ten minutes"
```

## workspace-git-metrics-attribution

**Git runtime metrics name the workspace git service's own commands and degraded polls**

On 2026-11-07, 56% of 557,138 git commands showed as `unattributed`, so the runtime metrics could not say whether checkout reads, watcher ignore scans, or polling drove the load. `WorkspaceGitService` now labels its direct commands (`checkout-read`, `workspace-observation:watch-root`, `workspace-aux:stash-list`), and its metrics report `degradedPollTargetCount` and `degradedPollIdleTargetCount`, the watches on degraded polling and those backing off to the idle ceiling.

```bash
cd packages/server && npx vitest run src/server/workspace-git-service.primitive.test.ts src/server/workspace-git-service.observation.test.ts --bail=1 -t "attributes Git commands submitted by a checkout read|outside the remote-poll set backs off to ten minutes"
```

## consecutive-turns-bounded-echo-wait

**the canonical-echo test bounds its wait for the submitted message and reports the traffic**

`agent-consecutive-turns.spec.ts` "keeps a submitted message height stable when its canonical echo arrives" holds the daemon's `user_message` stream item and waits for it. That wait had no timeout, so when the item never came the test died as a bare 60 s test timeout naming no step (attempt 1 on `main` 2026-11-05 and on branches; about 95 local runs under CPU throttle did not reproduce it). `waitForHeldAgentStreamItem` now takes a timeout, and on expiry throws with every client request and daemon message since the hold, so the next failure shows whether the client never sent or the daemon's echo never arrived. This changes how the test fails, not whether it passes.

```bash
grep -q 'Traffic since the hold' packages/app/e2e/support/helpers/daemon-websocket-gate.ts
```

## release-targets

**release tags build only the targets `RELEASE_TARGETS` enables: macOS Apple silicon, the experimental GPUI app for it, the Android APK and the npm packages by default**

Only `getpaseo/paseo` publishes the official packages to the npm registry. Fork tags use `npm-global-install-release.yml` to stamp the fork version and attach installable tarballs to GitHub Releases.

Official tags build every desktop platform, Docker, and npm. The fork's user ships macOS arm64, the APK and the npm tarballs their remote daemon installs from (leaving npm out of the first default left v0.15.904 and v0.15.905 without daemon packages), and the Intel macOS leg (20 to 28 minutes) lost its runner on a release and left the whole release a draft. `scripts/release-targets.mjs` resolves the variable, a dispatch's `targets` input, or the platform a tag or dispatch names, and every tag-triggered job checks its output before a runner starts. `finalize-rollout` expects manifests only for enabled desktop platforms, `merge-mac-manifest.mjs` takes one manifest per built arch, and a run with no desktop target publishes the release without manifests. The `changes` job runs the workflow contract tests without dependencies, so those tests stub the js-yaml scripts; the `typecheck` job runs the real manifest merge and validation tests. [fork-release.md](fork-release.md#release-targets) owns the target names and how to enable one. The proof runs the real finalize step against a stub `gh`.

The `MACOS_RUNNER` variable picks the machine for the Apple Silicon build, the macOS server tests and the Nix macOS build, with `macos-latest` when it is unset. GitHub had no runner for the arm64 build of v0.22.902 or v0.22.903, and a label written into the workflows would need a commit to change. [fork-release.md](fork-release.md#mac-runner) has the commands.

```bash
node --test scripts/release-triggers.test.mjs
node --test --test-name-pattern "RELEASE_TARGETS|release target|finalize|preserving release architectures|MACOS_RUNNER" scripts/ci-workflow.test.mjs
npx vitest run scripts/merge-mac-manifest.test.mjs scripts/validate-desktop-manifests.test.mjs --bail=1
grep -q 'npx vitest run scripts/merge-mac-manifest.test.mjs' .github/workflows/ci.yml
```

## gpui-release

**a stable release carries the experimental GPUI app for Apple silicon**

Official builds the GPUI app only inside its Nightly prereleases, and this fork publishes no Nightlies. `gpui-release.yml` builds `Paseo-GPUI-NATIVE-EXPERIMENTAL-macOS-arm64-<version>.dmg` from a `vX.Y.Z` tag, as the `gpui-macos-arm64` [release target](fork-release.md#release-targets), and attaches it to the release. It is a workflow of its own because the build takes 30 to 55 minutes and depends on young native packages: when it fails, the release is complete without it. The build, signing and notarization steps are copies of `nightly.yml`'s `gpui-macos` job, since that file is official's and has no reusable job; the proof compares the two step by step, so an official change to one shows up on the next sync.

GPUI has no web view and none of our native players, and the fork uses them where official does not: the phone source editor, Office, PDF, media and task video previews. Each has a `.gpui.tsx` variant that says it is not available, and Source shows files read-only as official's does (`source/editor/availability.gpui.ts`). `npm run gpui:bundle` refuses a bundle with a web view in it, but only by hand; the test below catches a new one in CI.

```bash
node --test --test-name-pattern "GPUI release|release target" scripts/ci-workflow.test.mjs
npm test --workspace=@getpaseo/app -- src/constants/gpui-web-views.test.ts --bail=1
grep -q "hasSourceEditor && size" packages/app/src/file-panels/source/panel.tsx
node --test scripts/release-triggers.test.mjs
```

## updates-from-fork-releases

**the desktop app, a host's Update button, download links and the changelog use the fork's releases**

Official names `getpaseo/paseo` in each of these. The desktop build passes the fork's repository to electron-builder, but since official's Nightly work (v0.22.0) `configureAppUpdateFeed` calls `setFeedURL` with its own constant, which overrides that, so the Mac app offered official releases and never the fork's. A host's Update button ran `npm install -g @getpaseo/cli@latest`, and the npm registry's package is official Paseo, so pressing it would have replaced the fork's daemon. `packages/protocol/src/release-repository.ts` now names the repository once. The host asks GitHub for the newest release (`fork-release-cli.ts`) and installs that release's CLI tarball, whose `@getpaseo/*` dependencies point at the same release; a host on a Nightly gets an error, because the fork has none.

Desktop releases are no longer paced: official spreads a release over 18 hours so a bad build reaches few users first, and with one user that is only a delay. The `rollout_hours` input still paces a manual run.

```bash
npx vitest run packages/desktop/src/features/app-update-feed.test.ts --bail=1
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/session/daemon/fork-release-cli.test.ts packages/server/src/server/session/daemon/npm-global-cli.test.ts --bail=1
npm test --workspace=@getpaseo/app -- src/desktop/updates/desktop-updates.test.ts --bail=1
node --test --test-name-pattern "reaches every install at once" scripts/ci-workflow.test.mjs
grep -q "RELEASE_REPOSITORY.owner" packages/app/src/changelog/internal/changelog-source.ts
```

## desktop-file-saving

**the desktop app may write the file you pick in a save dialog**

Since official's deny-by-default permissions (December 2026), the app's session allows a short list, and only for a check that names the app's main frame. Downloads stream into the file from `showSaveFilePicker` ([files-folder-download](#files-folder-download)), and `createWritable` then asks Electron for `fileSystem` with no `webContents` and `isMainFrame: false`, so the answer was always no: the save dialog closed, left an empty file, and the download failed. `isTrustedFileWrite` in `session-permissions.ts` allows it for writing one file, never a folder, from the app's own origin. Official downloads through a link, so it never asks.

```bash
npx vitest run packages/desktop/src/features/session-permissions.test.ts --bail=1
```

## release-single-creator

**every release workflow creates the tag's release through `scripts/github-release.mjs --ensure`, as a draft; every uploader resolves the same canonical release; npm publishes it once its tarballs are up**

A `vX.Y.Z` tag starts Desktop Release, Android APK Release (twice: `ensure-release` and the fork's APK job), npm Global Install Release and Release Notes Sync, and each checked for the release, then created one. GitHub lets several releases share a tag, so when they checked in the same second they all succeeded: v0.15.913 got a draft and two published releases, one empty one was marked Latest, and `finalize-rollout` failed to publish the draft with "Release.tag_name already exists". Official creates only drafts; the fork's npm and APK jobs created published releases, which is what made the publish fail. `ensureGitHubRelease` creates a draft, waits five seconds for concurrent creators to become visible, keeps the canonical release (the oldest published one, otherwise the oldest draft) and deletes the empty others; it never deletes a release with assets, and a duplicate that another creator's cleanup already deleted (a 404) counts as done. The lookup reads the newest page of 100 releases and, on a miss, every page, because the repository has more than 100 and a rebuild of an older tag would otherwise create a second release for it. Uploaders get the same release by the same rule, resolved again for every attempt (`upload-release-assets.mjs`) or addressed by release id (`finalize-rollout`'s `--asset-names`, `--download-asset`, `--delete-asset` and `--upload`), never by a lookup captured earlier: a draft's `untagged-…` slug 404s once npm publishes it. A workflow-level `concurrency` group across the workflows was ruled out: a group holds one running and one pending job and cancels the rest, which would have cancelled two of the four creators. The fork APK job waits for `ensure-release` instead of creating its own release, and the EAS job's second upload by tag is gone.

`publishGitHubRelease` (`--publish`) removes empty duplicates, then publishes the canonical release unless it already is. npm Global Install Release calls it right after uploading its tarballs, because the box's daemon and CLI install from them and macOS runner failures failed or cancelled the desktop publish twice in the week to 2026-11-12 (v0.15.910 needed reruns); leaving publication to `finalize-rollout` alone, as official does, would block those installs whenever desktop fails. `finalize-rollout` calls it last and only checks for duplicates when npm got there first. Publishing early exposes no half-ready desktop update: the desktop build jobs upload only non-`.yml` files, `finalize-rollout` uploads `latest-mac.yml` after them, and until it does the app reads the release as having no update. The APK job does not publish: npm is a default target that finishes well before the 50-minute APK, so a second publisher would never be the one that acts. The proof races three real `--ensure` processes against a fake `gh` that answers "no release" to all three and then publishes the survivor, and runs the real finalize step against a duplicate and against a release npm already published.

Every `gh` call in the script reads with a 256 MB `maxBuffer`: a page of 100 releases with their assets is several MB, and at execFileSync's 1 MB default v0.15.914's first lookup failed with `spawnSync gh ENOBUFS`.

```bash
node --test scripts/github-release.test.mjs scripts/sync-release-notes-from-changelog.test.mjs
node --test scripts/upload-release-assets.test.mjs
node --test --test-name-pattern "duplicate release|shared script|already published|updater manifests|during the step" scripts/ci-workflow.test.mjs
```

## hub-bootstrap-poll-budget

**the Hub bootstrap e2e waits up to 10 s for each frame it polls**

`owned-subscriptions.e2e.test.ts` "Hub bootstrap sends its server ID before the producer's synchronous snapshot" creates an agent through the Hub and polls for the response with `expect.poll`'s 1 s default. On a loaded Windows `server-integration` runner that wait timed out (2026-11-08) while the same server code passed the run before. The test's three polls take `HUB_POLL` (10 s), as the file's other polls already pass 5 to 10 s.

```bash
test "$(grep -c ', HUB_POLL' packages/server/src/server/owned-subscriptions.e2e.test.ts)" -ge 1
test "$(grep -c 'HUB_POLL,' packages/server/src/server/owned-subscriptions.e2e.test.ts)" -ge 2
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/owned-subscriptions.e2e.test.ts -t "Hub bootstrap sends its server ID" --bail=1
```

## lockfile-public-registry

**Registry packages resolve from registry.npmjs.org. The protocol compiler uses the integrity-pinned upstream GitHub release.**

A machine whose npm registry is a private mirror (the fork's dev box uses a cluster-internal proxy) writes the mirror's URL into every lockfile entry it adds. CI cannot reach the mirror, and npm 10 then dies with "Exit handler never called!" in every job, three attempts each, without naming the host. The v0.15.906 batch lost a full CI run this way. `scripts/lockfile-registry.test.mjs` fails on any entry outside `https://registry.npmjs.org/` and lists them. It runs in the `changes` job, which installs nothing, so a bad lockfile fails there before any job installs. Fix a hit by rewriting the host; the integrity hashes are the same tarballs.

```bash
node --test scripts/lockfile-registry.test.mjs
node --test --test-name-pattern "focused contracts" scripts/ci-workflow.test.mjs
```

## list-commands-daemon-deadline

**the daemon answers a command list within 10 s**

`list_commands_request` loads the agent (which can resume its provider) and asks the provider for its commands; Claude starts its CLI process for that, and a draft creates a whole provider session. None of it was bounded, so a stalled provider left the request unanswered and the composer's `/` popover silent until the client's 60 s RPC timeout. Loading and listing now run under one 10 s deadline (`LIST_COMMANDS_TIMEOUT_MS` in `session.ts`); past it the daemon replies with a "timed out" error the composer shows and retries.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/session.test.ts -t "never finishes listing commands" --bail=1
```

## list-commands-client-deadline

**the client gives up on a command list after 15 s**

`DaemonClient.listCommands` used the 60 s session RPC default. With the daemon answering within 10 s (`list-commands-daemon-deadline`), a reply that has not arrived by 15 s is lost, so the client rejects then and the composer's query retries, instead of holding the popover for a minute. `composer-autocomplete.spec.ts` failed attempt 1 this way on `main` and branches from 2026-11-03: a command request with no reply inside the test's 30 s.

```bash
npx vitest run packages/client/src/daemon-client.test.ts --bail=1 -t "bounds the wait for a command list"
```

## agent-chat-display-override

**an agent can override the Settings chat display, from the pane toolbar or the compact menu**

Settings › Chat › Chat display (full, collapse tool calls, collapse turns) applies to every chat. Each agent can now pick its own mode, or follow Settings. On wide layouts the pane toolbar carries a menu button next to maximize while the pane shows an agent: its glyph is the mode the chat renders, its tooltip names the mode and whether it comes from Settings or from this agent, and it reads as pressed while the agent has its own choice. Compact layouts have no pane toolbar, so the workspace ⋯ menu carries a `Chat display  <mode> ›` row, dotted while the agent has its own choice, leading to a page with the same options. The row is its own group between the workspace actions and the terminal profiles: the plugin rows and workspace actions keep their order above it, which `e2e/browser/plugin-buttons.spec.ts` asserts row by row. Both surfaces render `AgentChatDisplayOptions` (`packages/app/src/chat-display/`), with `Use Settings` first and the Settings value under it, so the way back is the first row.

The choice is the agent label `paseo.chat-display`, written with `update_agent`. A label lives in the daemon with the agent, reaches every device through the agent's own updates, and goes when the agent goes, and every daemon already accepts it, so the feature needs no protocol change and no `server_info.features` gate. The fork's `ui_state` store was the other candidate and was rejected: it would need a new namespace, and older apps fail validation on any `ui_state.updated` carrying a namespace they don't know, which breaks the protocol contract. Wire labels can't delete a key, so following Settings writes an empty value, and the app reads any value that isn't a mode as following Settings.

```bash
npm test --workspace=@getpaseo/app -- src/chat-display/agent-override.test.ts --bail=1
grep -q "useAgentChatDisplay(serverId, agentId).effective" packages/app/src/agent-stream/view.tsx
grep -q "<AgentChatDisplayToolbarButton" packages/app/src/screens/workspace/workspace-desktop-tabs-row.tsx
grep -q "chatDisplayMenu.trigger" packages/app/src/screens/workspace/workspace-header-menu.tsx
```

## e2e-owned-process-groups

**app e2e children lead their own process groups, and a run reaps the groups an earlier run left behind**

Upstream starts Metro and the per-worker daemons as plain children and stops them only from teardown. Playwright's runner has no SIGTERM handler, so a runner ended with SIGTERM, SIGHUP or SIGKILL skipped teardown and left Metro and the worker daemon running under PID 1, and even Ctrl-C, which does run teardown, left the daemon; one worktree collected ten of them, 16–19 GB in swap, over 29–38 hours. `spawnOwned` / `forkOwned` / `spawnTsx` (`packages/app/e2e/support/helpers/spawn-node.ts`) now start each child as a process-group leader and record it per checkout (`owned-processes.ts`). `killProcessTree` sends SIGTERM then SIGKILL to the group and to any group a member started (the daemon's terminal worker runs `setsid`, so killing the daemon's group alone orphaned it); an `exit` hook kills live groups, and SIGTERM/SIGHUP are handled where Playwright leaves them unhandled (the runner, not its workers). Global setup and teardown reap groups whose recording process is dead, matching the leader's start time rather than a name pattern. [testing.md](testing.md) owns the rule; `packages/app/scripts/e2e-process-leak-check.mjs` is the full-harness proof.

```bash
npx vitest run packages/app/e2e/support/helpers/owned-processes.test.ts --bail=1
grep -q 'reapAndReport("an earlier run")' packages/app/e2e/support/global-setup.ts
```

## files-folder-switcher

**Files browses folders outside the workspace, read-only, with a list or thumbnail grid**

Agents, and subagents above all, save screenshots and logs outside the workspace: in their own worktree or `/tmp`. Upstream Files lists only the workspace, and a chat link to such a folder went to the local file manager, which a remote daemon does not have, so the user got a toast and could not review the evidence. Files now has a folder switcher (Workspace, Recent, Subagents, Browse folder…), chat folder links outside the workspace open there, a preview of an outside file has Show in folder, and any root can show as a grid of daemon-made thumbnails. The full behaviour is in [explorer-sidebar.md](explorer-sidebar.md#files-folders), the permission rule in [permissions.md](permissions.md#reading-and-changing-files-outside-a-workspace).

Changes addresses files relative to the Git checkout. For a nested project, Duplicate also accepts the registered checkout root after checking that it contains the workspace. Other operations keep the workspace boundary.

Official files changed: `workspace-files-session.ts` refuses `fs.entry.*` changes whose root is outside every active workspace (resolved through symlinks), so official `daemon-e2e/filesystem.e2e.test.ts`, which wrote into unregistered temp folders, registers each one with `registerWorkspace` first and deletes it in `onTestFinished` with retries, after the daemon shuts down, as the file's checkout tests already do (Windows refused the immediate `rmSync` with EBUSY); `file-explorer-pane.tsx` takes `readOnly` and the list/grid toolbar controls; `files-panel.tsx` picks the root; `outside-folder.ts` opens Files instead of the file manager when the host has `filesFolderSwitcher`; `add-project-flow.tsx` gains a folder-picker mode on one host; `file-pane/pane.tsx` mounts the Show in folder bar; `session.ts`, `websocket-server.ts`, `operation-permissions.ts` and `messages.ts` carry the two new RPC pairs and the feature flag. Recent folders live in their own daemon store (`$PASEO_HOME/projects/workspace-recent-folders.json`), not `ui_state`: a new `ui_state` namespace would break older apps that validate `ui_state.updated` (see `agent-chat-display-override`). There is no push; the switcher refetches when it opens. Thumbnails use pure-JS Jimp plus the jsquash WebP decoder on a worker thread rather than sharp, whose per-platform native binaries would ride into every desktop and Docker build.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/session/files/workspace-files-session.test.ts packages/server/src/server/file-explorer/thumbnails/service.test.ts packages/server/src/server/workspace-recent-folders/store.test.ts --bail=1
npm test --workspace=@getpaseo/app -- src/file-explorer/folders/model.test.ts src/add-project-flow/model.test.ts --bail=1
grep -q "readOnly={isOutside}" packages/app/src/panels/files-panel.tsx
grep -q "openInFiles(folderPath)" packages/app/src/workspace/open-in-file-manager/outside-folder.ts
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/daemon-e2e/filesystem.e2e.test.ts -t "file explorer" --bail=1
```

## files-image-gallery

**an image opened from Files pages through its folder's other images**

The user reviews agents' screenshots in the Files grid, and each one meant closing the preview and picking the next tile. A file tab showing an image now pages to the previous or next image of the same folder, in the order Files shows it (sort and hidden files included), skipping everything that is not an image: Left and Right on web and desktop, hover-revealed buttons and a "3 / 12" hint, and a swipe on phones. The behaviour is described in [explorer-sidebar.md](explorer-sidebar.md#files-folders).

- **The list comes from Files' own listing.** `file-explorer/gallery/model.ts` reads the folder from the session store's explorer state for the root Files shows, so any image tab whose folder Files has listed pages, including one opened from a chat link. One image, or a folder Files never listed, shows the plain viewer.
- **Paging retargets the tab.** The store's `replaceTab` keeps the tab id for a same-kind target, so the gallery stays mounted, the title follows, and Escape, Back and sheet Close behave as for any file tab. Reopening the first image from Files lands on that same tab. On a phone the image is a sheet, and a sheet paged from alpha to beta still holds alpha's id, so revealing alpha again stacked a second sheet with that id: React's "two children with the same key" in `SheetTabs`. `placeTargetInSheet` now uses the target's id only when no sheet or tab holds it.
- **Images load ahead.** `gallery/image-cache.ts` holds each image's URL and pixel size for the image on screen and its two neighbours, keeps six released ones for paging back, and frees older URLs. The observed file version reloads the image on screen when it changes on disk.
- **Swipe never fights zoom.** When a drag pages, how far, and where it stops are pure worklets in `gallery/paging.ts`. The native pager is one Reanimated strip with slides at their folder index, so a landed page needs no reset frame. It retargets the tab as the finger lifts, not when the slide ends, because a touch during the slide cancels the animation and its end callback. It pages only while the image is fitted (`isZoomedIn` in `zoomable-viewport/geometry.ts`), and it blocks the mobile sidebar open gestures while it is on screen.
- **Chat images and attachments keep the single-image lightbox.** They are scattered across messages with no folder order to page through.

Official files changed: `stores/workspace-layout-store.ts` gives a revealed sheet the target's id only when it is free. `file-pane/pane.tsx` renders the gallery when the built-in image panel would show a gallery image, and takes the image kind from the extension before the stat lands so a page does not flash Loading; a plugin panel chosen for images keeps the plain path. `zoomable-viewport/{types.ts,index.tsx,index.web.tsx,image.tsx}` report `onZoomChange`, and the native viewport disables its one-finger pan while the content is fitted, so an outer swipe can activate. Fitted content is never larger than the viewport, so that pan moved nothing there; `geometry.test.ts` checks this for the image preview's fit and the attachment lightbox's.

```bash
npm test --workspace=@getpaseo/app -- src/file-explorer/gallery src/components/zoomable-viewport/geometry.test.ts --bail=1
npm test --workspace=@getpaseo/app -- src/stores/workspace-layout-store.test.ts --bail=1 -t "paged sheet"
grep -q "occupiedTabIds" packages/app/src/stores/workspace-layout-store.ts
grep -q "useImageGallery({" packages/app/src/file-pane/pane.tsx
grep -q ".enabled(zoomed)" packages/app/src/components/zoomable-viewport/index.tsx
grep -q "const zoomed = isZoomedIn(toolbarScale);" packages/app/src/components/zoomable-viewport/index.tsx
grep -q "onZoomChange?.(zoomed)" packages/app/src/components/zoomable-viewport/index.web.tsx
test -f packages/app/e2e/browser/files-image-gallery.spec.ts
```

## workspace-links

**agents link workspaces and main previews; one tap opens them in the app**

Agents used to report work by workspace title, and the user hunted for each one in the sidebar. A workspace link is `paseo://h/<serverId>/workspace/<workspaceId>`, and its main preview is the same URL plus `/preview` (`packages/protocol/src/workspace-link.ts`). It reuses the scheme and host shape of the existing agent deep link. The workspace ID is percent-encoded, not the app route's `b64_` segment, so the parser never runs the legacy base64 guess.

- **Tool results.** `create_workspace` and `list_workspaces` add `link` (a Markdown link titled with the workspace) and `url` to each workspace, plus `previewLink` and `previewUrl` when `paseo.json` marks a `"preview": true` service. `list_workspace_scripts` adds the preview pair. Local results get the calling daemon's `serverId`. A destination host's results are built on the calling daemon in `host-operations` from the destination's `serverId` and the scripts in its `fetchWorkspaces` rows, so the destination daemon needs no update. A daemon with no `serverId` omits the links. The fields are additive, and nothing new runs on an older daemon or app, so there is no `server_info.features` gate.
- **MCP instructions.** The agent MCP server sets `instructions` (`AGENT_MCP_INSTRUCTIONS` in `mcp-server.ts`), which clients put into every agent's system prompt. It is one sentence, because it costs tokens on every turn. Providers that take Paseo tools natively (OMP, OpenCode with the bridge) do not read MCP instructions; they still get the fields, and the bundled skill describes them.
- **Opening.** `MarkdownRenderer` checks every link press against the parser before its file and URL handling (`workspace-links/open.ts`), so assistant text, tables, plans, previews and plugin Markdown all open workspace links in the app and never in an external browser. The text recognizer also linkifies bare `paseo://` URLs. A host that isn't online, or a workspace missing from a loaded workspace list, gets a toast and no navigation. Before the list loads, navigation goes ahead and the workspace screen owns the missing state. A preview link opens the workspace, then the workspace screen opens its preview through the same start-then-open path as the header's Open preview (`workspace-links/preview-requests.ts`), so it lands in the server browser when that switch is on. The screen owns this because only it knows which Browser its URLs go to. The link press only records the request in `workspace-links/preview-request-store.ts`, kept apart from the screen's hook: Markdown renders in every surface and test, and importing the hook from there pulled the toast host and script actions into each of them (two app test files failed to load on CI). A workspace without a preview opens with a toast.
- **No chip.** Links stay plain coloured text: [markdown rendering](markdown-renderer.md#engine-constraints) keeps link variants colour-only, because native pills replace text runs.

```bash
npx vitest run packages/protocol/src/workspace-link.test.ts --bail=1
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/mcp-server.test.ts -t "workspace links" --bail=1
npm test --workspace=@getpaseo/app -- src/workspace-links/resolve.test.ts src/components/markdown/renderer.test.ts --bail=1
grep -q "if (openWorkspaceLink(event.url)) return;" packages/app/src/components/markdown/renderer.tsx
grep -q "useWorkspacePreviewRequests({" packages/app/src/screens/workspace/workspace-screen.tsx
grep -q "fetchRemoteWorkspacesDirect(client, parsed, destination)" packages/server/src/server/agent/host-operations/index.ts
grep -q "selectCompatWorkspaceMcpList(collected, parsed, destination)" packages/server/src/server/agent/host-operations/index.ts
grep -q "previewLink" skills/paseo/SKILL.md
```

## agent-messages-collapse

**messages from other agents fold to one line each, and consecutive ones from the same agent fold into one row**

An orchestrator's chat fills with what its agents send it: full "Sent by X" bubbles, and their Agent finished, error and permission rows. While the agent-messages display is Collapsed, each received message draws as one row (sender, the first line of its own words with the `[agent … · role]` header and Markdown marks removed, and the time on wide layouts), and consecutive rows from the same agent fold into one row, "Mautic owner · 3 messages", which opens in place to list them. Nothing is reordered and nothing groups across agents: another agent's row ends the group, because it can change how the orchestrator handles the rows after it. A later group from an agent that already has a row in the same run of agent rows reads "3 more messages". A closed group hides the turn summaries of the turns its rows started. The folded row is a one-line bubble on the message side, in the user bubble's `surface3` fill and corners, with the sender in `foreground` at `fontWeight.medium` and the preview or count muted (`agent-message-fold/rows.tsx`). It first shipped as the tool-row badge, and the user could not tell a message had arrived among the tool and notification rows around it.

Under Collapse turns, a folded agent row's turn runs through the turns the recipient then started on its own (a task notification, a background wake) up to the next input: a user message, another agent's row, or a heartbeat, the rows `isTurnTrigger` names. One summary covers that work and only the last reply stays; a wake still running stays open below the folded part. Every other host still ends at its own canonical turn, so the user's own prompts keep each wake's reply visible. The fold first ended at the message's own turn, and the user saw the next wake's task notification, its footer and its live thinking under a message they had folded. Under Full and Collapse tool calls a fold changes only the message, since nothing folds turns there. The mock provider's `wake N times after this turn` prompt starts those wakes for `agent-message-fold.spec.ts`. The user's own messages and the agent's own replies never fold. It is display only: nothing about storage or delivery changes. Official `turn-collapse.spec.ts` checks the full "Sent by" bubble, so its received-message specs pin `agentMessagesDisplay: "expanded"`; they were added while Collapsed was the default, when they found no bubble without it, and they keep the seed so a default change cannot break them. And `expectSenderAlignedWithBubble` lines the collapse chevron that now ends the sender row up with the bubble: it used to take the sender button's next sibling as the bubble, which is now the chevron. The sender shrinks inside that row (`minWidth: 0`), so a long name truncates and the chevron stays on the bubble's edge; without it the name pushed the chevron 22 px past the bubble on a phone.

The mode is part of the chat display control from [agent-chat-display-override](#agent-chat-display-override): the pane toolbar menu and the compact chat display page add a "Messages from agents" section with Collapse all and Expand all. Picking one saves it as this agent's mode and clears the reader's one-by-one choices, so one control does both jobs. It is the agent label `paseo.agent-messages`, for the same reasons as `paseo.chat-display`, and an empty value follows Settings. Settings › Chat › Agent messages is the global default, Expanded: every message shows in full until the reader folds it, one at a time or with Collapse all, or sets Collapsed in Settings. The default was Collapsed until 2026-11-09, chosen because an orchestrator's agent traffic buried its own replies; the user then found folded messages easy to miss and wants full messages by default, with folding by choice. Opening a single row or group is session-only state (`agent-message-fold/store.ts`), so it does not write to the daemon on every press.

The fold runs in `createStreamPresentation` after turn collapse and travels on each row as `agentFold`. The list redraws a row only when its identity changes, so a fold kept beside the rows left toggled rows stale until something else redrew them; `withFold` hands back a new row only when that row's fold changed.

```bash
npm test --workspace=@getpaseo/app -- src/agent-stream/agent-message-fold src/chat-display/agent-messages-override.test.ts --bail=1
grep -q "foldAgentRows(collapse(projection, input), input)" packages/app/src/agent-stream/presentation.ts
grep -q "useAgentMessagesDisplay" packages/app/src/agent-stream/view.tsx
grep -q "agent-messages-collapse-all" packages/app/src/chat-display/options.tsx
grep -q "settings-agent-messages-display" packages/app/src/screens/settings/chat/chat-section.tsx
test "$(grep -c 'agentMessagesDisplay: "expanded"' packages/app/e2e/browser/turn-collapse.spec.ts)" -ge 3
grep -q 'data-testid="agent-message-collapse"' packages/app/e2e/browser/turn-collapse.spec.ts
grep -q 'agentMessagesDisplay: "expanded",' packages/app/src/hooks/use-settings/storage.ts
grep -q 'agentMessagesDisplay: z.enum(\["collapsed", "expanded"\]).catch("expanded")' packages/app/src/hooks/use-settings/storage.ts
grep -q "spansWakes: agentMessages && ((host) => isFoldedAgentRow(host, agentMessages))" packages/app/src/agent-stream/presentation.ts
grep -q "borderTopRightRadius: theme.borderRadius.sm" packages/app/src/agent-stream/agent-message-fold/rows.tsx
grep -q "parseAutonomousWakeCount(turn.prompt)" packages/server/src/server/agent/providers/mock-load-test-agent.ts
npm test --workspace=@getpaseo/app -- src/agent-stream/turn-collapse/model.test.ts src/agent-stream/presentation.test.ts --bail=1
```

## terminal-exit-keeps-last-output

**a terminal keeps the output its process printed just before exiting**

xterm parses `terminal.write` asynchronously, and node-pty reports exit once the pty closes, which is often before the child's last chunk is parsed. Upstream's `onExit` disposed the headless terminal right away, so a command that prints and exits at once (`node -e "process.stdout.write(...)"`) sometimes showed an empty screen, its subscribers never got that output, and the exit info read an empty buffer. node-pty already holds `exit` until the pty socket closes, so no data arrives after exit; the loss is the queued parse. `createTerminal` now drains the parser (an empty write's callback) before it emits exit and disposes, and while it drains, replies to terminal queries (DA, DSR, OSC colour) and client input no longer go to the dead pty. `terminal.test.ts`'s "argv reaches the child" failed about 1 run in 8 from this. The proof fakes node-pty so the last output and the exit land in one tick.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/terminal/terminal-exit-output.test.ts --bail=1
```

## send-message-receiver

**a Send message row names the agent it went to, then what it said**

An orchestrator's `send_agent_prompt` row read "Send message [agent 137b1363-… · Release lead] The founder ruled…": the bracketed header names the sender, which is the orchestrator itself, so the user could not see who received the message. The row now reads "Send message Postiz hosted app · The founder ruled…", the way Respond to permission already names its agent. The receiver comes from the call's `agentId` through the same `useTargetAgentTitle` lookup that row uses; an agent this host does not know reads as the first 8 characters of its ID. The preview drops the `[agent … · role]` header with `stripAgentMessageHeader`, which the [agent message fold](#agent-messages-collapse) rows use as well. The expanded detail's Agent field reads "Postiz hosted app (<id>)", inline and in the phone sheet. Grouped summaries ("Sent message ×2") keep the catalog's completed label. The mock provider's `call send_agent_prompt to <agentId>: <prompt>` prompt draws the row for `agent-message-fold.spec.ts`.

```bash
npx vitest run packages/protocol/src/paseo-tool-presentation/index.test.ts --bail=1 -t "names the receiver"
npm test --workspace=@getpaseo/app -- src/tool-calls/presentation.test.ts --bail=1
grep -q "context: sentMessage()," packages/protocol/src/paseo-tool-presentation/catalog.ts
grep -q "targetAgentTitle={targetAgentTitle}" packages/app/src/components/tool-call-sheet.tsx
grep -q 'targetAgentTitle={targetAgentTitle}' packages/app/src/tool-calls/detail-level/overview/view.tsx && grep -A5 'openToolCall({' packages/app/src/tool-calls/detail-level/overview/view.tsx | grep -q targetAgentTitle
grep -q "parseSendAgentPromptCall(prompt)" packages/server/src/server/agent/providers/mock-load-test-agent.ts
```

## open-agent-from-timeline

**every Paseo tool row in the chat opens what it names**

Paseo tool rows and notification rows end in an always-visible trailing control (an icon alone on phones) that opens what the row names (`tool-calls/use-open-agent.tsx`): **Open agent** (`create_agent`, agent-scoped tools, `unarchive_agent`, and `agentNotificationMetadata` notifications), **Open workspace** (`create_workspace`, `inspect_workspace`, `rename_workspace`, `update_workspace`, `unarchive_workspace`), **Open terminal** (`create_terminal`, `capture_terminal`, `send_terminal_keys`, and `start_workspace_script` once its result names a terminal), **Open schedule** (`create_schedule`, `update_schedule`, `inspect_schedule`, `pause_schedule`, `resume_schedule`, `run_schedule_once`, `schedule_logs`, `create_heartbeat`), **Open pull request** (`subscribe_change_request`, `change_request_update`), **Open browser** (`browser_new_tab` and `browserId` tools, desktop or server browser), **Open task** (`create_backlog_task`, `update_backlog_task`, `get_backlog_task`), and **Open file** (`generate_image`, `view_video`, `transcribe_audio` when a workspace file opener is available on that host).

`getToolCallOpenTarget` resolves the typed target from `PASEO_TOOL_CATALOG`'s per-tool `openTarget` declaration, `agentNotificationMetadata`, or `change_request_update`'s URL label. `unwrapMcpResult` unwraps Claude Code's `{ output }` envelope (object or JSON text) alongside `structuredContent` and single-text MCP `content`, so stored and live Claude rows open and expand their Result fields without daemon changes. Rows that failed or canceled, removed the target (archive, kill, delete, close tab), list many items, still lack an ID while running, point at a disconnected host, or name a terminal or browser tab the app knows is closed show no button.

```bash
npx vitest run packages/protocol/src/paseo-tool-presentation/open-target.test.ts packages/protocol/src/paseo-tool-presentation/agent-ref.test.ts --bail=1
npx vitest run packages/app/src/tool-calls/use-open-agent.test.ts --bail=1
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/agent-messages/envelope.test.ts -t "notification is a plain tool call" --bail=1
grep -q "renderTrailing={renderOpenTarget}" packages/app/src/components/message.tsx
grep -q "renderOpenTarget: group ? undefined : openTarget" packages/app/src/tool-calls/detail-level/overview/view.tsx
```

## sheet-host-clips-on-web

**a bottom sheet's hosting container clips on web, so nothing can scroll a sheet off its snap**

Gorhom draws each sheet inside a full-screen hosting container with `overflow: hidden`. On web, `hidden` still scrolls when something inside is brought into view: `focus()` without `preventScroll`, find in page, or Playwright's scroll before a click. A sheet slides up from below the screen, so anything revealed while it slides scrolls the container, and nothing scrolls it back. The sheet then rests above its snap by that much, with its handle over the backdrop. Focusing the tab switcher's row menu while the switcher slid in scrolled its container 339 px and left the handle at y = −1; in CI the same thing made `compact-workspace-sheet.spec.ts` time out tapping the backdrop at (10, 10), which the switcher's handle covered. The `@gorhom/bottom-sheet` patch makes the container `overflow: clip` on web, which clips the same way and cannot be scrolled. Native keeps `hidden`. The e2e "nothing inside a sheet can scroll it off its snap" scrolls every ancestor of a settled sheet's handle and fails without the patch (the handle moved 338 → 138).

```bash
test "$(grep -c "Platform.OS === 'web'" patches/@gorhom+bottom-sheet+5.2.14.patch)" -ge 3
grep -q "Platform.OS === 'web' ? 'clip' : 'hidden'" node_modules/@gorhom/bottom-sheet/lib/module/components/bottomSheetHostingContainer/BottomSheetHostingContainer.js
grep -q 'nothing inside a sheet can scroll it off its snap' packages/app/e2e/browser/compact-workspace-sheet.spec.ts
```

## overview-group-sheet-visible-frame

**the overview tool-call group sheet ends its list at the sheet's visible edge, so its latest call shows at the lower snap**

Gorhom lays a sheet out at its highest snap (95% here) and slides it down to the lower one (60%), so a list sized to the sheet ends about a third of a screen below the bottom edge. The group sheet scrolls its list to the end as calls arrive, which left the newest calls there, out of reach of any scrolling because the list was already at its end. Only dragging the sheet up showed them. `compact overview tool calls` passed upstream because Playwright's scroll before clicking the last call scrolled the hosting container, which [sheet-host-clips-on-web](#sheet-host-clips-on-web) stops; the click then timed out with the call "outside of the viewport". The sheet now wraps its content in `SheetVisibleFrame`, which the combobox and `AdaptiveModalSheet` already use, and the spec asserts the latest call is fully in the viewport once the list has scrolled to it. Without the frame that assertion fails.

```bash
grep -q '<SheetVisibleFrame>' packages/app/src/tool-calls/detail-level/overview/sheet.tsx
grep -q 'await expect(badges.last()).toBeInViewport({ ratio: 1 });' packages/app/e2e/browser/tool-call-overview-sheet.spec.ts
```

## workspace-labels-settled-measure

**the labels e2e measures a filter row only once it is shown and has stopped moving**

`workspace-labels.spec.ts` measured the label filter's "Urgent" row right after opening the filter page. A flyout first renders a hidden copy off screen to measure itself (`menu-overlay.tsx`, `WEB_MEASURING_STYLE`), then remounts placed and scales in. Under 4× CPU throttling the hidden copy lived for about 100 ms, then the row reappeared at its place and grew from 27 to 28 px. `locator.boundingBox()` returns `null` for an element that is replaced between resolving it and measuring it, and `settled()` threw on that `null` at once instead of polling, so CI failed with "expected a visible element to measure". `settled()` now treats a missing or hidden box as not settled yet, and returns the box that matched, so `size()` reads both halves from one frame.

```bash
grep -q '(await locator.isVisible()) ? await locator.boundingBox() : null' packages/app/e2e/browser/workspace-labels.spec.ts
grep -q 'const { width, height } = await settled(locator);' packages/app/e2e/browser/workspace-labels.spec.ts
```

## creation-and-command-list-bounded-waits

**the live-pin and command-list e2e name the step that hung and report the traffic it saw**

Two tests failed on their first CI attempt and passed on retry (PR #174, 2026-11-09), and CI keeps no artifacts for a retried pass. `new-workspace-live-pin.spec.ts` "keeps a pin made before the creation response arrives" died as a bare 120 s test timeout: it waits on the Create click and on `delayBrowserAgentCreatedStatus`'s create request and creation response, and none of the three had a timeout of its own. `submitNewWorkspacePrompt` and those two waits now take an optional bound, and the live-pin test sets one below its budget for each. On expiry they throw with the step name and what was seen: the button state, the composer text and any alert for the click, the session message types with request ids for the two waits. The first local failure with these bounds read "Waiting for the create request" with no `workspace.create.request` in the traffic, which led to [new-workspace-create-waits-for-model](#new-workspace-create-waits-for-model). `composer-autocomplete.spec.ts` "lists commands again when / is typed after the list failed" found no `/help` after the second `/` and has not reproduced locally (29 runs). On failure it now reports whether the popover was open and what it showed, the input value, and every `list_commands` request and reply since the second `/`. Other callers of these helpers are unchanged. These change how the tests fail, not whether they pass.

```bash
grep -q 'Session traffic since the delay was installed' packages/app/e2e/support/helpers/new-workspace.ts
grep -q 'Clicking Create: not done within' packages/app/e2e/support/helpers/new-workspace.ts
grep -q 'waitForDelayedCreatedStatus({ timeoutMs: 30_000 })' packages/app/e2e/browser/new-workspace-live-pin.spec.ts
```

## new-workspace-create-waits-for-model

**New workspace's Create stays unavailable until the draft's model resolves**

Create was enabled from the moment the screen opened. Until the providers snapshot and the form preferences resolve the draft's model, `composerState.selectedProvider` is null, so a press in that window threw "Select a model" and sent nothing, while the picker showed a model a moment later. Enter did the same. That is the cause of the live-pin flake: unthrottled on this box it failed 4 of 5 runs, with "Select a model" under the composer and no create request. The screen now passes `isSubmitBlocked` to `Composer` while `isModelLoading` is true and no provider is known yet. The new `Composer` prop disables the button and Enter without locking the input, which `isSubmitLoading` would do under `preserve-and-lock`. A host whose providers resolve to none still enables Create and shows "Select a model" on press. `new-workspace-create-waits-for-model.spec.ts` holds the providers snapshot and fails without the change (Create enabled).

```bash
grep -q 'isSubmitBlocked={isSubmissionInFlight || isResolvingModel}' packages/app/src/screens/new-workspace-screen.tsx
grep -q 'isSubmitBlocked ||' packages/app/src/composer/index.tsx
test -f packages/app/e2e/browser/new-workspace-create-waits-for-model.spec.ts
```

## server-browser-tabs-on-every-device

**Every client shows the same server tabs in a workspace, with the page's icon**

The user wanted server tabs synced across devices. The host's tab list decides which server tabs a workspace has on every client (`packages/app/src/server-browser/host-tabs.ts`): a tab any client opens appears in the background on the others, a tab the host ends leaves every client, and pins follow. Before, only agents' tabs and popups reached other clients. Order, pane and the front tab stay per client. The opener places its own new tab in front, so the sync skips user tabs in a workspace while this client has an open in flight there, and skips a tab this client is closing until the host answers. The only official file touched is `workspace-screen.tsx`, which passes the server id to `openNewServerBrowserTab`. The host reads each page's icon (`server-browser/favicon.ts`) into the tab's optional `favicon`, kept with a suspended tab; phones draw it with expo-image, so an SVG icon shows there too. See [Server browser](server-browser.md), "Viewing".

The tests fail without the change: another client's tab never opens here, the second device of the Playwright spec never shows the tab the first one opened, and the host reports no `favicon`.

```bash
npm test --workspace=@getpaseo/app -- src/server-browser/host-tabs.test.ts src/server-browser/favicon-icon.test.tsx --bail=1
grep -A2 "openNewServerBrowserTab({" packages/app/src/screens/workspace/workspace-screen.tsx | grep -q "serverId: normalizedServerId"
grep -q "favicon: z.string().optional()" packages/protocol/src/server-browser/rpc-schemas.ts
```

## server-browser-title-mark-gives-way

**An Existing browser's title mark gives way to a page that keeps its own title, and tabs lost with the browser say so**

From v0.15.909, opening server tabs on the Existing engine crashed the user's Chrome (22 times on 2026-11-11). Every crashpad dump faulted at one offset in the browser process, PartitionAlloc's out-of-memory crash, with about 16 GiB committed. The workspace pages of the app under test run a title observer that puts `document.title` back whenever it changes. Paseo's observer re-marked it in reply, and the two traded writes in a microtask loop that never yielded: the page stopped answering Paseo's commands, and each write sent the browser process a title update until it filled its allocator pool. The mark now gives way past 10 re-marks a second per document (`window-title.ts`). Headless (light) and Managed Chrome carry no mark and were never affected. [Server browser](server-browser.md) has the mark's rules and how to read such a crash.

A tab that closed with the browser keeps its id answered with `browser_tab_closed` and a message to open a new tab. Before, its id fell through to the broker's "not associated with a connected browser automation host". A new tab within a minute of an Existing browser going away waits up to 10 s (`reattachWaitMs`) for it to answer again, so the 3 s restart of a supervised Chrome does not fail it.

The title test fails without the rate limit: the page and the observer trade 10,000 writes. The host tests fail without the lost-tab record and the wait.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/server-browser/window-title.test.ts --bail=1 -t "stops marking a page that puts its own title back"
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/server-browser/server-browser-host.test.ts --bail=1 -t "closed with the browser|went away to come back"
```

## server-browser-console-budget

**A server tab stops reading a flooding page's console, and says how much it dropped**

A page that logs in a tight loop sends Chrome's browser process one event per console call while Paseo has the Runtime domain on; past what Chrome can forward, it holds the rest in memory and every tab on the shared CDP connection waits behind them. Each tab now reads at most 1,000 messages or 1 MB a second (`console-budget.ts`); past that it turns the Runtime domain off at the page, turns it back on after a pause that doubles while the page keeps flooding (2 s up to 5 min) once the in-flight events stop, discards what Chromium stored meanwhile, and writes a "N console messages dropped" warning that `browser_logs` and the console panel show. Measured on a 50 MB/s console page: Chrome held 0.4–1.0 GB after 45 s without it; with it, Chrome peaked at 90–200 MB in three of four runs (940 MB in one) and drained back to its baseline in three. A new tab during the flood still waits for Chrome to drain: that stall is Chrome's, and the budget does not remove it. The rules are in [Server browser](server-browser.md).

The test floods a fake page with 3,000 messages; without the budget the tab never turns the Runtime domain off.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/server-browser/server-browser-host.test.ts --bail=1 -t "logs in a tight loop"
```

## server-browser-suspend-idle-tabs

**An idle server tab is suspended instead of closed, so the user comes back to the page the agent left**

The user wanted to come back and see where the agent left a tab. Closing a tab after 30 minutes untouched freed its memory but lost the page; Chrome's Memory Saver cannot do it, because every Paseo tab is active and has a DevTools session (see [managed-chrome-memory-saver](#managed-chrome-memory-saver)). After 10 minutes untouched the tab now keeps its URL, title, size, scroll position and a JPEG of the page, and its target closes; a viewer or an agent's command reloads it (fork modules `server-browser-host.ts`, `server-browser-tab.ts`, `suspended-tab-store.ts`). Official files: `messages.ts` declares `features.serverBrowserSuspend` and `websocket-server.ts` reports it; `browser-automation/rpc-schemas.ts` adds the optional `suspended` tab field and the optional `notice` on the execute response; `browser-tools/tools.ts` prints both, so an agent learns that the page reloaded and its refs are stale. A new tab past the 8-tab limit suspends the live tab used longest ago that nobody watches instead of failing, and `browser_new_tab`'s answer names it; with every tab watched it fails as before. The app's viewer streams only while its tab is on screen (`use-screencast.ts`), because a tab retained behind another kept a stream open and so never counted as idle. The rules and the measurement are in [Server browser](server-browser.md).

The host tests fail without the change: the idle sweep closes the tab, and nothing reloads, restores or marks it.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/server-browser/server-browser-host.test.ts --bail=1 -t "suspend|wakes the tab|daemon restart|maxSuspendedTabs|waking tab|every tab is watched"
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/browser-tools/tools.test.ts --bail=1 -t "suspended server tab"
npm test --workspace=@getpaseo/app -- src/server-browser/input.test.ts --bail=1 -t "streamingViewport"
grep -q "serverBrowserSuspend: serverBrowserOf" packages/server/src/server/websocket-server.ts
grep -q "serverBrowserSuspend: z.boolean().optional()" packages/protocol/src/messages.ts
```

## managed-chrome-memory-saver

**Managed Chrome runs with Memory Saver on, at Maximum**

The user asked for Chrome's Memory Saver at Maximum (`MemorySaverModeSavings` = 2) on Managed Chrome, in Window and Headless modes, without system-wide policy files and without touching an Existing browser. `prepareChromeProfile` (`engines.ts`), which only Managed Chrome uses, writes `performance_tuning.high_efficiency_mode` = `{ state: 2, aggressiveness: 2 }` into the profile's `Local State` on every start; Chrome 153 reads it back as set. Chrome never discards a tab that is active in its window or has a DevTools session attached, including under memory pressure, and every Paseo tab is both, so nothing an agent or viewer uses is ever unloaded. Measured: no discards and the same memory with and without it (397 MB against 395 MB over 10 minutes with 6 tabs). [Server browser](server-browser.md) has the details.

The test fails without the setting: the profile keeps Memory Saver off.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/server-browser/engines.test.ts --bail=1 -t "Memory Saver"
```

## managed-chrome-headless-macos-windows

**Managed Chrome runs headless on macOS and Windows, Settings says so, and CI runs it there**

Window mode needs an X display, which only Linux hosts have. On macOS and Windows it fell back to `--headless=new` on the Window profile, with the `HeadlessChrome` user agent, while Settings still offered Window. The user chose Headless as the only mode on those hosts. `resolveServerBrowserEngine` (`bootstrap.ts`) maps a saved Window to Headless there, and the daemon reports `features.serverBrowserChromeHeadlessOnly`, so Settings drops the Window/Headless control and says Chrome runs headless on this host. The same unit fixed two bugs that would have stopped Managed Chrome on Windows: `chrome.exe` is never on `PATH`, so `resolveChromeExecutable` now looks where the installers put it (and in `~/Applications` on macOS), and `chrome.exe --version` prints nothing and opens a window, so the version for the user agent comes from the installer's version folder. Official files: `messages.ts` declares the flag, `websocket-server.ts` reports it, `ci.yml` runs `test:managed-chrome` (a step in `server-integration (windows-latest)` and `server-tests (macos-latest, file observation)`), `scripts/ci-workflow.test.mjs` pins both steps, and `packages/server/package.json` adds the script. [Server browser](server-browser.md) has the behaviour.

The unit tests fail without the change: a saved Window stays Window on darwin and win32, Chrome is not found under Program Files, and the Windows version read runs `--version`.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/server-browser/engines.test.ts --bail=1 -t "headless on macOS and Windows|Windows installers|~/Applications|version folder"
npm test --workspace=@getpaseo/app -- src/server-browser/engine-mode.test.ts --bail=1 -t "macOS or Windows host"
node --test --test-name-pattern "Managed Chrome is checked" scripts/ci-workflow.test.mjs
grep -q "serverBrowserChromeHeadlessOnly: z.boolean().optional()" packages/protocol/src/messages.ts
grep -q "serverBrowserChromeHeadlessOnly:" packages/server/src/server/websocket-server.ts
```

## files-folder-download

**download a folder from Files as a zip, and stream every session download to disk**

Files can download any folder row (Download as ZIP in its context menu, tree and grid) and the open folder (the header's Download button: the root in the tree, the current folder in the grid). The daemon streams a zip named after the folder, with entries under one top folder of that name. The zip holds what Files lists (dot-named entries follow the hidden-files toggle), resolves file symlinks only inside the workspace, skips folder symlinks, special files, unreadable entries and entries that vanish mid-walk, retries when the host runs out of descriptors (EMFILE/ENFILE) instead of dropping the entry, and opens one file at a time (`file-download/folder-zip.ts`, yazl for Zip64). Any other failure ends the zip with a message that names the entry and the reason, and `/api/files/download` returns that message instead of a generic one.

Over a direct TCP connection the client gets a token from `fs.folder.get_download_token.request` and the browser or native downloader fetches `/api/files/download` (the token store now carries a `kind`). When a proxy in front of the host refuses a page's request (CORS, a login redirect, an error page) or drops it midway while its WebSocket works, web and Electron read the file over the session into memory instead; the host's own refusal, which is JSON, is shown. Over relay, SSH, socket or pipe, files and folders both use `fs.download.open/read/close`: the client pulls a slice at a time (2 MB, three reads in flight) and asks for the next only after writing the last, so neither the app nor the daemon holds more than the slices in flight (`file-download/session-downloads.ts`, `DaemonClient.openDownloadStream`). This replaces the session path's whole-file read and its 64 MB cap, which stays only for daemons without `server_info.features.downloadStream` and for task attachments. `SessionDelivery.authorizeFileReply` admits `fs.download.read.request` next to `file_explorer_request`: without it a modern client receives none of a slice's frames and fails with "Download incomplete".

Where the app writes each slice (`packages/app/src/downloads/download-destination*.ts`): iOS and Android append to a cache file through one `expo-file-system` handle, then share it as before. Web uses File System Access (`showSaveFilePicker`) where it exists, which covers Chrome and Edge on desktop and Electron, so Electron never reaches the service worker below (its `paseo://` scheme could not host one until [media-file-preview](#media-file-preview) allowed it). Other browsers in a secure context (Chrome on Android, Firefox, Safari) get a service worker scoped to `/download-stream/` that answers a hidden iframe with a streamed attachment, so the browser's own download manager writes the file. A plain-HTTP LAN origin without File System Access still builds a Blob, capped at 64 MB. The toast shows progress (bytes and speed when the total is unknown) and a cancel button; cancelling or failing deletes the partial file and closes the daemon's stream.

A zip was chosen over a File System Access "save as folder" path: one file is what a phone's share sheet and every browser accept, and a folder picker works only in Chromium and over the relay would cost a round trip per file.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/file-download/folder-zip.test.ts packages/server/src/server/session/files/workspace-files-session.test.ts --bail=1
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/daemon-e2e/file-download.e2e.test.ts -t "folder download" --bail=1
npm test --workspace=@getpaseo/app -- src/stores/folder-download.test.ts src/stores/download-store.test.ts src/downloads/session-download.test.ts --bail=1
grep -q 'owner.request.type === "fs.download.read.request"' packages/server/src/server/session/owned-subscriptions/index.ts
grep -q 'fileKind === "directory" || fileExists' packages/app/src/components/file-actions-menu.tsx
grep -q 'testID="files-download-folder"' packages/app/src/components/file-explorer-pane.tsx
test -f packages/app/public/download-stream/sw.js
```

## restart-status-without-reprobes

**Daemon status reuses a recent provider probe, and a settings restart reconnects as soon as the replacement answers**

`daemon-lifecycle.spec.ts` failed in CI on the v0.15.912 batch ("settings restart waits for a replacement worker", both attempts at its 60 s budget). No batch commit caused it. Locally the batch and main run the restart the same way: the old worker exits in 0.1 s and the new one listens in about 4 s. On main CI the test used 31–36 s of its 60 s, and the batch's shard 4 ran every test about 1.5× slower from its first minute. Two delays on the restart path took that margin:

- Upstream now shares per-provider probes across status reads and invalidates them when a provider changes. A caller can request a fresh result with `forceRefresh`.
- The settings restart polled status while the client reconnected on its own exponential backoff, which came back about 9 s after the replacement was ready. `observeReplacement` (`screens/settings/daemon-lifecycle.ts`) now calls `reconnect` on each failed poll, which `host-page.tsx` maps to `daemonClient.ensureConnected()`, for restart and update alike.

On this box the target test went from a median of 44.5 s on main (56 s on the batch, one timeout in four) to 36–38 s, and the whole spec passes, including "shows the processes it could not close", which failed here on main.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/agent-manager.test.ts --bail=1 -t "probes once for callers that accept a recent answer"
npm test --workspace=@getpaseo/app -- src/screens/settings/daemon-lifecycle.test.ts --bail=1
```

## desktop-browser-loading-pages

**agent browser tools answer on desktop tabs whose page is still loading**

Over 2026-11-10 and 11, agents' browser tools on desktop-app tabs failed about 190 times: 133 broker timeouts ("Browser automation timed out after 15000ms", 7 of them `close_tab`), 45 `screenshot_no_frame`, 8 `new_tab` registration timeouts and 2 `ERR_ABORTED (-3)`. Of the other timeouts, 115 came while a `new_tab`, `navigate` or `reload` on a dev-server page was still loading. `browser-loading.electron.mjs` reproduces each cause in real Electron through `browser-tabs.e2e.mjs`:

- **Electron's `webContents.executeJavaScript` does not run while the main frame is loading.** It waits for `did-stop-loading`, so one image or request that never finished stalled every snapshot, evaluate, wait and screenshot paint check until the broker gave up. `page-lifecycle.ts` runs page scripts with `mainFrame.executeJavaScript`, which runs on the current document at once.
- **A script still awaiting when the page commits a new document never settles.** The commit now rejects it with "The page navigated to … while the script was running"; `browser_wait` keeps polling the new page.
- **CDP `Runtime.evaluate` waits for a pending navigation to commit.** Dialog capture installed and drained its prompt shim through it on the per-tab CDP queue, so a reload or navigate to a slow server stalled every later command on the tab. The shim now runs as a page script.
- **`loadURL` resolves at the load event and rejects with ERR_ABORTED when the page redirects by script.** `navigate` settles at the new document's DOM-ready, treats a replaced navigation as landing on its replacement, reports the URL the tab landed on, and after 10 s answers that the page is still loading and what to call next, inside the broker's 15 s.
- **`snapshot`, `evaluate` and `screenshot` on a tab whose first page has not committed** wait for it within 10 s instead of reading the blank initial document.
- **`getWebContentsId()` throws at `did-attach` in a hidden window** and becomes readable a few hundred milliseconds later. Registration waited for the next guest event, which on a slow first page came after `new_tab`'s 5 s wait. `resident-webviews.ts` retries on a timer after `did-attach`. See [Failures and recovery](browser-localhost-routing.md#failures-and-recovery).
- **The loopback proxy's `server.close()` waited for pooled guest sockets**, which held the last `close_tab` of a remote workspace past the broker budget. The proxy destroys its client sockets first.
- **The broker's own timeout names the host, the tool and the next step**, and `browser_*` tool text passes a host's `browser_timeout` message through instead of a generic line.

Official files changed: `browser-automation/{service.ts,ipc.ts}` and their tests, `server/browser-tools/{broker.ts,tools.ts}` and their tests, `desktop/browser/resident-webviews.ts` and its test, and `desktop/e2e/browser-tabs.e2e.mjs`, which runs the loading regression (alone with `PASEO_DESKTOP_BROWSER_LOADING_ONLY=1`).

The server browser runs a vendored copy of the engine (`server-browser/engine/`, from `scripts/sync-server-browser-engine.mjs`), so `ServerBrowserTab` implements the same `TabContents` contract: `loadDocument` settles at `Page.domContentEventFired` after the main frame's commit, and `executeJavaScript` reports a script whose document went as `PageNavigatedError`. Chromium holds page-bound CDP commands until a pending navigation commits, so there a script waits for the commit for at most 8 s and then fails with what to call next; see [Loading pages](server-browser.md). v0.15.913's first batch synced the engine without the adapter, and the server's drift test caught it; that test is in the proof below.

```bash
npx vitest run packages/desktop/src/features/browser-automation/ipc.test.ts packages/desktop/src/features/browser-automation/service.test.ts packages/desktop/src/features/browser-loopback-proxy.test.ts --bail=1
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/browser-tools/broker.test.ts packages/server/src/server/browser-tools/tools.test.ts --bail=1
npm test --workspace=@getpaseo/app -- --project browser src/desktop/browser/resident-webviews.browser.test.ts --bail=1
grep -q "runBrowserLoadingRegression" packages/desktop/e2e/browser-tabs.e2e.mjs
grep -q "loadDocument: (url: string) => loadDocument(contents, url)" packages/desktop/src/features/browser-automation/ipc.ts
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/server-browser/engine-sync.test.ts packages/server/src/server/server-browser/server-browser-host.test.ts --bail=1
grep -q "loadDocument: (url) => this.loadDocument(url)" packages/server/src/server/server-browser/server-browser-tab.ts
```

## config-read-turn-share

**the large project config gate measures the longest turn's share of the work, not milliseconds**

`paseo-config-file.test.ts` "keeps main-thread work below 20ms while admitting large configs" failed on Windows CI in v0.15.910 at 32 ms. Windows counts thread CPU in ~15.6 ms ticks (that run's readings were 0, 15, 16 and 32), so one callback that crosses two tick boundaries reads 31 ms, and a slower runner does more real work per turn. A fixed millisecond budget measured the runner. The test, now "spreads a large config's main-thread work across many turns", asserts that the longest turn, less one counter step, is under a quarter of the read's total main-thread CPU. That share does not depend on runner speed. Validating every script in one turn makes it about 1: with the chunking removed it read 66 ms against an allowed 19.3 ms. `measureMainThreadWork` (`test-utils/main-thread-work.ts`) reports `totalCpuMs` and the counter's measured `cpuResolutionMs` for it.

```bash
grep -q "cpuResolutionMs" packages/server/src/test-utils/main-thread-work.ts
npx vitest run --config packages/server/vitest.config.ts packages/server/src/utils/paseo-config-file.test.ts --bail=1 -t "spreads a large config"
```

## packaged-smoke-appimage-tmpdir

**Each packaged-smoke launch extracts the AppImage into its own temporary folder**

`packages/desktop/e2e/packaged-app-smoke.js` launches the same AppImage several times with `--appimage-extract-and-run`: the CLI shim's cold daemon start and stop, then the app itself. The AppImage runtime extracts to `$TMPDIR/appimage_extracted_<hash>`, where the hash comes from the image alone, so every launch shared one folder. On the v0.15.914 batch the app launch reused a folder the previous launch was deleting on exit ("File exists and file size matches, skipping") and exited with code 127 before opening its debugging endpoint. `createDefaultDaemonEnv` now gives every launch environment a fresh `TMPDIR`.

```bash
grep -q 'TMPDIR: createTempDir("paseo-smoke-tmp-")' packages/desktop/e2e/packaged-app-smoke.js
```

## pin-workspace-tabs

**A workspace tab can be pinned; a pinned tab cannot be closed until it is unpinned**

The user wanted to pin tabs so they stay open. "Pin tab" / "Unpin tab" sit in every tab's menu (the context menu on desktop and web, the tab switcher's actions on phones). A pinned tab keeps its size, title and place, shows a pin (`WorkspaceTabPinIndicator`), and loses its close button. It stays where the user put it: the tab bar moves nothing to the left. Pins are `pinnedTabIdsByWorkspace` in the app-local layout store, persisted beside the layout and written only while a tab is pinned (fork module `packages/app/src/workspace-tabs/pinned-tabs.ts`). Official files: `workspace-layout-store.ts` refuses `closeTab` and `closePane` for a pinned tab, moves a pin when a draft becomes its agent or a tab is retargeted, and forgets pins on purge; `workspace-layout-actions.ts` keeps pinned tabs through reconcile, so a pinned agent tab outlives its archive and shows the archived agent, and a pin follows duplicate tabs into their keeper; `workspace-screen.tsx` ignores every close gesture on a pinned tab (button, middle-click, Cmd/Ctrl+W, menu) and drops pinned tabs from bulk closes; `workspace-tab-menu.ts`, `workspace-desktop-tabs-row.tsx`, `workspace-tab-presentation.tsx`, `workspace-tab-trailing-accessory.tsx` and `tab-switcher.tsx` render the entry, the pin and a disabled Close; `desktop/browser/automation/handler.ts` refuses an agent's `browser_close_tab` on a pinned desktop browser tab with `browser_denied`. A server browser tab's pin lives on the host, because its idle close runs there: `browser.server.tab.pin.request`, the tab's optional `pinned` and `features.serverBrowserTabPin` (`messages.ts`, `websocket-server.ts`, `operation-permissions.ts`, `daemon-client.ts`), with the rules in [Server browser](server-browser.md). Archiving is not blocked; [agent lifecycle](agent-lifecycle.md#tabs-vs-archive) says why.

`workspace-layout-storage.ts` also lists every tab kind now. It lacked `server_browser`, `codeServer`, `loop` and `background_task`, and validated storage deletes the whole saved blob when one tab fails to parse, so one open server browser tab wiped every workspace's saved layout on the next write. `EVERY_TAB_KIND_IS_STORED` fails to compile when a kind is missing again.

Kinds a saved layout drops (`commit_diff`, `new_tab`, `isEphemeralTabTarget`) offer no Pin and the store refuses to pin them, since the pin could not outlive a reload. A pinned server tab stays reachable after a restart: the host serves no tab list before its restore finishes, and a client reopens a host-pinned tab its layout lacks.

The tests fail without the change: the store closes a pinned tab, reconcile drops a pinned archived agent's tab, a layout holding a server browser tab does not come back after a reload, the host closes a pinned suspended tab by cap or age and lets an agent close a pinned tab, a client subscribing during the restore gets a list without the pinned tab and never gets it back, and a commit diff tab can be pinned.

```bash
npm test --workspace=@getpaseo/app -- src/workspace-tabs/pinned-tabs.test.ts src/server-browser/host-tabs.test.ts --bail=1
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/server-browser/server-browser-host.test.ts --bail=1 -t "pinned|first tab list"
grep -q "serverBrowserTabPin: serverBrowserOf" packages/server/src/server/websocket-server.ts
grep -q "serverBrowserTabPin: z.boolean().optional()" packages/protocol/src/messages.ts
grep -q '"browser.server.tab.pin.request": "workspace.write"' packages/server/src/server/authorization/operation-permissions.ts
```

## file-sheet-open-as-tab

**a file opened on a phone can be moved from its sheet into a tab**

Before upstream v0.12.0, every file a phone opened became a tab. Upstream's #6827 moved files into a closable bottom sheet so the phone's tab strip holds only agents and terminals, and gave the sheet's Open as tab button to Paseo subagents only. The sheet is modal, so on a phone a file could no longer stay open beside its chat or be switched back to, and the user reported that files could not be opened as tabs any more. The fork keeps upstream's sheet as the default and lets a file sheet offer Open as tab too: the same `openTabInFront` move a subagent sheet uses, keeping the tab's id and state. Revealing a file that is already a tab focuses the tab, as upstream does for every target.

Moving a tab remounts its panel, and the file editor keeps unsaved text in the mounted view (the web editor and the [native WebView editor](#native-file-editor) alike), so the sheet hides Open as tab while its tab is modified and shows it again once the autosave lands.

Official files changed: `panels/panel-manifest.ts` sets `file`'s `compactSheet` to `{ openAsTab: true }`. `screens/workspace/sheet-pane/sheet-pane.tsx` reads the tab's `modified` attribute and offers the button only when the policy allows it and the tab is not modified. `e2e/browser/compact-workspace-sheet.spec.ts` expects the button on a file sheet instead of its absence. The fork spec `compact-file-open-as-tab.spec.ts` covers the phone flow: the button, its absence while a save is held, the move into the switcher, and a later chat link focusing the tab.

```bash
npm test --workspace=@getpaseo/app -- src/panels/fork-file-sheet-open-as-tab.test.ts --bail=1
grep -q "const canOpenAsTab = sheet.policy.openAsTab && !modified;" packages/app/src/screens/workspace/sheet-pane/sheet-pane.tsx
test -f packages/app/e2e/browser/compact-file-open-as-tab.spec.ts
```

## native-file-editor

**a phone edits files in the same CodeMirror editor as web and desktop**

Official Paseo shows every file read-only on iOS and Android: its native editor is a placeholder reading "Source editing is available on web and desktop", and upstream's mobile editor (#3884, a CodeMirror page in a WebView) has been an open, unmerged pull request since 26 August 2026. The user asked to edit files from the phone. The fork ports #3884's approach onto the current file panels: `source/editor/view.tsx`, the native variant of `FileEditorView`, re-exports `source/editor/native/host.tsx`, which runs the web editor's CodeMirror from a bundled page in a WebView. Files up to 1 MiB open in Source as on web; larger files keep the read-only view.

- **One buffer, the web's model.** `EditableTextFile` and `FileEditorModel` are shared with web, so autosave, Save, conflicts, Reload and Overwrite behave the same. The page holds only the editor; `native/session.ts` mirrors its text on the host and turns its changes back into the file's own line separator, as the web editor does with `sliceString(…, lineSeparator)`.
- **Small messages.** A keystroke crosses the bridge as a change range in LF coordinates, not the whole file. The whole text crosses only on mount and when the file changed on disk.
- **A change carries its revision.** A reload from disk and a keystroke can cross the bridge in opposite directions. Each replacement bumps the revision, each change names the revision it was typed against, and the host drops a change for an older one. Upstream's PR applies such a change to the new text, and the result autosaves.
- **Configuration crosses by value.** The themed wrapper builds a new theme object on every render, and the toolbar re-renders on every cursor move. The host compares the serialized filename, vim setting and theme, so it reconfigures the page only when one of them changed; reconfiguring per keystroke reset vim to Normal mode after every key.
- **The same editor.** `native/runtime.ts` uses the web editor's `editorBaseExtensions` and `editorTheme` from `extensions.web.ts`, its Markdown-only wrapping and its vim mode. The page adds `monospace` after the app's mono font, which the WebView may not have. Find in file stays web-only.
- **The page is generated and committed.** `npm --prefix packages/app run build:source-editor-webview` bundles `native/webview-entry.ts` into `native/webview-html.ts` (about 1.4 MB, mostly Lezer grammars), and EAS post-install rebuilds it. `webview-html.test.ts` fails when the committed page is stale or its policy allows any network. The page loads nothing: `default-src 'none'`, and the host refuses every navigation after the first.
- **The keyboard.** The workspace sheet now keeps its snap while the soft keyboard is up and ends its frame above the keyboard (`keyboardBehavior="extend"`, `keyboardBlurBehavior="restore"`, `SheetVisibleFrame`), the settings the app's other sheets with text fields use.

Official files changed: `source/editor/view.tsx` re-exports the native host instead of the placeholder. `source/panel.tsx` edits files up to `MAX_EDITABLE_BYTES` on every platform, not only on web. `screens/workspace/sheet-tabs.tsx` gets the keyboard settings above. `packages/app/package.json` adds `build:source-editor-webview` and runs it in `eas-build-post-install`.

`host.browser.test.tsx` runs `host.tsx` against the committed page in Chromium, with a test double for `react-native-webview` that loads the page in an iframe: a keystroke saves the file with its CRLF endings, a change on disk shows in the editor, a line target selects its line, and vim stays in Insert mode while the panel re-renders (it fails when the configuration is compared by identity). `session.test.ts` drops a change typed against a replaced revision, and fails without that check.

```bash
npm test --workspace=@getpaseo/app -- src/file-panels/source/editor/native --bail=1
npm test --workspace=@getpaseo/app -- --project=browser src/file-panels/source/editor/native/host.browser.test.tsx --bail=1
grep -q 'export { FileEditorView } from "./native/host";' packages/app/src/file-panels/source/editor/view.tsx
grep -q "if (size <= MAX_EDITABLE_BYTES) return <EditableTextFile" packages/app/src/file-panels/source/panel.tsx
grep -q 'keyboardBehavior="extend"' packages/app/src/screens/workspace/sheet-tabs.tsx
grep -q "build:source-editor-webview" packages/app/package.json
```

## find-in-chat-mobile

**Find in chat on phones: the header menu opens it, and iOS and Android get the engine web has**

Official chat find opens on Cmd/Ctrl+F and exists only on web: the native `chat-find/index.tsx` was a stub ("Native has no chat find"). A phone has no such key, so the feature was unreachable in the phone-width web app and absent on iOS and Android. The fork's own older find (`2dc24afe0`, retired in `f96b02267` for upstream's) was keyboard-only too, so phones never had it.

- **Opening it.** The compact header's ⋯ menu has a "Find in chat" row above "Chat display" whenever the tab on screen is an agent. It calls `requestChatFind` (`chat-find/open-request.ts`); the chat on screen subscribes while it is the active panel. The menu engine already delays an iOS selection until the sheet is gone, so the bar's field takes focus without a second delay.
- **The bar.** The same `PaneFind` widget as desktop, at the top of the chat under the header: the soft keyboard covers the bottom, and the composer stays where it is. Next, Previous, the "3 of 12" count and Close are the widget's own. Android's back button closes the bar.
- **One engine.** `ChatFindModel` and the host search are shared (`chat-find/shared.ts`); only the viewport half differs. Web walks the rendered DOM. Native has no rendered text to walk, so an occurrence there is a match in the message's source text (`chat-find/native-viewport.ts`), the text the host searched. A match inside a link target counts on native and has nothing to show.
- **Highlight on native.** The renderer supports `==text==`. `markMarkdownMatch` (`chat-find/marks.ts`) wraps the occurrence, the renderer parses highlights for that one message only, and every other `==` in its prose is escaped so turning the syntax on marks nothing else. An occurrence in an inline code span marks the whole span. One in a fenced block or a link target cannot be marked, so the message gets a bar in the gutter in the highlight colour instead. A prompt is plain text and gets an exact highlight.
- **Scrolling on native.** The list is an inverted `FlatList` with no item layouts. `scrollToMessagePoint` scrolls by index (`use-native-scroll-to-message-point.ts`): a row the list has not rendered fails the index, the hook jumps to its estimated offset and retries. The match's position inside a tall row is its offset in the source text as a fraction of the row, an estimate, so a match deep in a row lands lower in the viewport than one at the top (`native-scroll-point.ts`). A message outside the mounted history window or not loaded yet goes through the same `revealLoadedMessage` and timeline fetch as web.

Official files changed: `chat-find/index.tsx` is the native implementation instead of the stub. `chat-find/index.web.tsx` subscribes to the open request and takes its host operations and status text from `shared.ts`; `ranges.web.ts` takes the query pattern from `query-pattern.ts`. `ChatFindExpansion` hands its child the occurrence to mark (null on web). `strategy-native.tsx` wraps each history row to learn its height, exposes `scrollToMessagePoint` and sets `onScrollToIndexFailed`. `message.tsx` renders a prompt through `ChatFindPlainText` and marks an assistant message. `markdown/renderer.tsx` takes `highlightMarks`; `markdown/styles.ts` styles the highlight. `workspace-header-menu.tsx` has the row.

`marks.test.ts` runs marked messages through the library's own parser. `chat-find.spec.ts` "phone" opens find from the menu at 390 px on a touch screen, walks matches with the buttons, and lands on a prompt that was not loaded. Native rendering of the highlight and the scroll were not run on a device here; check both on the first device build.

```bash
npm test --workspace=@getpaseo/app -- src/agent-stream/chat-find/marks.test.ts src/agent-stream/chat-find/native-viewport.test.ts src/agent-stream/native-scroll-point.test.ts --bail=1
grep -q 'testID="workspace-header-find-in-chat"' packages/app/src/screens/workspace/workspace-header-menu.tsx
grep -q "createNativeFindViewport" packages/app/src/agent-stream/chat-find/index.tsx
grep -q "onChatFindRequest(serverId, agentId" packages/app/src/agent-stream/chat-find/index.web.tsx
grep -q "scrollToMessagePoint," packages/app/src/agent-stream/strategy-native.tsx
grep -q "scrollToMessagePoint," packages/app/src/agent-stream/strategy-native.tsx
grep -q "findMark={findMark}" packages/app/src/agent-stream/view.tsx
grep -q "ChatFindPlainText messageId={messageRowId}" packages/app/src/components/message.tsx
grep -q "highlightMarks ? MD4C_FLAGS_WITH_HIGHLIGHT" packages/app/src/components/markdown/renderer.tsx
```

## quotes

**a quote reaches the agent as prompt text, not as an attachment**

Quote puts a message, or a selection, in the composer as a card (`quotes/`, a `quote` kind of `UserComposerAttachment`) and `dispatchComposerAgentMessage` writes it ahead of what the user typed (`serializeQuotedPrompt`). The protocol gets no quote attachment: provider history is the durable transcript, and every provider hands attachments back as plain text after a restart or an import, so a structured quote would survive only until the first rehydration. `splitComposerAttachmentsForSubmit` skips the kind, `parseQuotedPrompt` turns the text back into cards in the user bubble, and the three header strings are wire format kept out of i18n.

The footer's Quote and Ask a side question buttons follow Turn stats: a completed-turn footer without stats (an interrupted or failed turn, a provider that reports none) shows neither, because the user found the row crowded where there was nothing to act on. A selection can still be quoted there.

Official files changed: `components/message.tsx` (the Quote buttons, the user bubble's cards), `agent-stream/turn-footer.tsx`, `composer/actions.ts` and `composer/index.tsx`, `stores/draft-store/` (a `quote` draft attachment and `attachQuote`), `panels/agent-panel.tsx` (the `ChatQuoteProvider`), `components/markdown/renderer.tsx` and `assistant-selection-copy/content.web.ts` (the selection menus).

```bash
npm test --workspace=@getpaseo/app -- src/quotes src/composer/actions.test.ts src/stores/draft-store --bail=1
grep -q 'if (attachment.kind === "quote") {' packages/app/src/composer/attachments/submit.ts
grep -q "serializeQuotedPrompt" packages/app/src/composer/actions.ts
grep -q 'maxWidth: "100%"' packages/app/src/quotes/quote-card.tsx
npm --prefix packages/app run test -- --project=browser src/agent-stream/turn-footer.browser.test.tsx
```

## side-questions

**a side question is a read-only native fork the daemon enforces, and it keeps the source's prompt cache**

A side question is a native fork of a Claude session registered as its own agent under the label `paseo.side-question-of`, opened by `agent.side_question.open.request` and gated on `server_info.features.sideQuestions`. The behaviours worth a command:

- **Read-only whatever the source allows.** A `PreToolUse` hook denies every tool outside `Read`, `Grep`, `Glob`, `WebFetch`, `WebSearch` and `ToolSearch`, and `canUseTool` denies the same set. A hook runs before permission rules, so a source in `bypassPermissions` with `Bash(*)` allowed cannot let a call through. The acceptance test runs real Claude Code against a stub of the Messages API: the source's write and `touch` change the disk, the side question's identical calls fail with "Side questions are read-only." and change nothing. Removing the hook makes it fail.
- **The cache is reused.** The side question's first request starts with the source's whole last request (system, tools, history) and names the source's session in `X-Claude-Code-Session-Id`. The latest point forks the transcript through the SDK's `forkSession` with no boundary, not the CLI's `resume` with `forkSession: true`, because registering an agent needs a real session id; the same test proves the prefix is the same. Tools are denied at call time, never removed, because removing one rewrites the tool definitions at the front of the prompt. The notice that says "this is a side question" rides in the first prompt, not the system prompt, for the same reason, and `projectAgentMessages` strips it from the timeline.
- **Locked and quiet.** `AgentManager` rejects mode, model, thinking, feature and reload-with-overrides changes for the label. The session starts no MCP servers and no user or project hooks, and has no cache warm-up, auto-compaction or restart recovery. It never sends a push notification, is archived with its chat, and stops its process after five idle minutes whatever `agents.idleRuntimeCleanup` says.
- **Hidden by the label, not `internal`.** The sidebar, History, the workspace status, the attention picker and auto-opened tabs skip it (`isWorkspaceRootAgent`, `useAggregatedAgents`, `useAgentHistory`, `pickAttentionAgent`); the Side questions pill lists it. An internal agent would be hidden from the listing the pill needs.
- **Continue as a full session** is `nativeForkAgent` on the side question with the main chat's config (`buildNativeForkLaunch`), so the new tab gets its mode and tools and none of the limits.

Official files changed: `agent-manager.ts`, `agent-prompt.ts`, `agent-messages/envelope.ts`, `agent-storage.ts`, `agent-sdk-types.ts`, `providers/claude/agent.ts`, `providers/claude/native-fork.ts` and `rewind.ts`, `idle-runtime-cleanup/index.ts`, `restart-recovery/index.ts`, `session.ts`, `websocket-server.ts` and `authorization/operation-permissions.ts`, protocol `messages.ts` and `agent-labels.ts`, the client's `daemon-client.ts`; in the app `panels/agent-panel.tsx`, `panels/panel-manifest.ts`, `composer/` (the `side_question` input mode), `agent-stream/turn-footer.tsx`, `agent-stream/view.tsx` and `subagents/workspace-root-policy.ts`.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/providers/claude/agent.side-question.local.e2e.test.ts --bail=1
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/agent-manager.side-question.test.ts packages/server/src/server/agent/side-question.test.ts packages/server/src/server/agent/providers/claude/side-question-policy.test.ts packages/server/src/server/agent/agent-messages/side-question-notice.test.ts --bail=1
npx vitest run packages/protocol/src/messages.side-question.test.ts --bail=1
npm test --workspace=@getpaseo/app -- src/side-questions src/panels/fork-file-sheet-open-as-tab.test.ts src/subagents/workspace-root-policy.test.ts --bail=1
grep -q 'useOptionalCloseCurrentTab()' packages/app/src/side-questions/use-side-question-wiring.ts && grep -q 'useContext(PaneContext)?.closeCurrentTab' packages/app/src/panels/pane-context.tsx
grep -q "sideQuestionPreToolUseHook" packages/server/src/server/agent/providers/claude/agent.ts
grep -q "agent?.provider === \"claude\"" packages/app/src/side-questions/model.ts
grep -q "idleAfterMs: SIDE_QUESTION_IDLE_STOP_MS" packages/server/src/server/agent/agent-manager.ts
```

## website-e2e-github-fixture

**the website e2e serves GitHub from a local fixture**

The root route's loader reads the latest release and the star count from `api.github.com` on every page, and with a cold KV cache it blocks on that fetch, so a GitHub failure is a 500 on every SSR page. CI's preview starts with an empty cache and an unauthenticated runner, and the website mockups step failed on its first SSR requests (`/agents`, `/download`, `/docs/cli` all 500 while `/logo.svg` was 200) until a GitHub fetch got through. `GITHUB_API_URL` (default `https://api.github.com`) now sets the base, and `playwright.config.ts` points it at `e2e/github-server.mjs`. To reproduce the old failure, run the suite in a network namespace with no route out (`sudo unshare -n`): every SSR page is a 500 without the fixture and a 200 with it.

```bash
npx vitest run packages/website/src/latest-release.test.ts --bail=1 -t "configured GitHub API"
grep -q 'GITHUB_API_URL: "http://127.0.0.1:8189"' packages/website/playwright.config.ts
```

## claude-compaction-summary-handoff

**carry Claude Code's latest compaction summary into provider-switch handoffs and cross-provider forks**

Paseo's SQLite timeline stores only a `{ type: "compaction" }` marker, so switching providers or cross-provider forking a compacted Claude session previously dropped everything older than the 80-item / 100k-char tail. `readLatestClaudeCompactionSummary` reads the latest non-sidechain `isCompactSummary: true` entry from `<claudeProjectDir>/<sessionId>.jsonl` (capped at 30k chars) and prepends it to `<chat-history-summary>` ahead of the recent messages in both `buildProviderSwitchHandoff` and `buildAgentForkContextAttachment`.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/providers/claude/compaction-summary.test.ts packages/server/src/server/agent/provider-switch/handoff-context.test.ts packages/server/src/server/agent/activity-curator.test.ts --bail=1
grep -q "readLatestClaudeCompactionSummary" packages/server/src/server/agent/agent-manager.ts
grep -q "readLatestClaudeCompactionSummary" packages/server/src/server/session.ts
```

## schedule-cache-warm-up-cap

**expose `cache_warm_max_pings` (1–12) in the Schedule form when prompt cache warm-up is enabled**

Schedules already support `prompt_cache_ttl` and `cache_warm`, and the daemon already respects `cache_warm_max_pings` (1–12 pings) from `featureValues`. `schedule-prompt-cache.ts`, `schedule-form-model.ts`, and `schedule-form-sheet.tsx` now expose a "Warm-up cap" selector whenever a Claude schedule has an explicit cache window (`5m` or `1h`) and warm-up is enabled, omitting `cache_warm_max_pings` when left on default or when warm-up is off.

```bash
npm test --workspace=@getpaseo/app -- src/schedules/schedule-prompt-cache.test.ts src/schedules/schedule-form-model.test.ts --bail=1
grep -q "schedule-cache-warm-up-cap-trigger" packages/app/src/components/schedules/schedule-form-sheet.tsx
```

## claude-profile-auto-compact-window

**allow Claude Agent Profiles to cap `CLAUDE_CODE_AUTO_COMPACT_WINDOW` per profile**

Claude Agent Profiles can set `options.auto_compact_window` (`"default"` or `"150k"`..`"750k"`) in `agent-profile-form-fields.tsx` without adding clutter to the composer toolbar. `ClaudeProviderOptionsSchema` validates the option, `applyClaudeAutoCompactWindowOverrideEnv` maps it to `CLAUDE_CODE_AUTO_COMPACT_WINDOW` on launch (overriding defaults when set, leaving them untouched for `"default"`), and `ClaudeAgentSession` strips it from SDK options and flags a query restart if changed live.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/providers/claude/agent.env.test.ts -t "auto_compact_window" --bail=1
npm test --workspace=@getpaseo/app -- src/agent-profiles/internal/profile-form-model.test.ts --bail=1
grep -q "agent-profile-feature-row-auto_compact_window" packages/app/src/agent-profiles/settings/agent-profile-form-fields.tsx
```

## gateway-image-generation

**every harness can generate images through CLIProxyAPI**

`generate_image` is a Paseo tool, not a per-harness integration, so any agent with Paseo tools can use the Gateway's image models. It is registered only while CLIProxyAPI is set up. It defaults to the newest GPT image model the Gateway lists, keeps the Gateway key in the daemon, and accepts only files that are PNG, JPEG or WebP by content. Codex gets a longer tool timeout for Paseo's server because it cuts a slow call off regardless of progress.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/tools/image-tools.test.ts --bail=1
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/providers/codex-app-server-agent.test.ts --bail=1 -t "injects MCP servers as per-server dotted overrides"
```

## manual-refresh-reads-again

**a manual checkout refresh never returns a read that started before it**

Opening a project starts a forced refresh that reads git and then waits on the forge lookup. A manual refresh used to join it, so an edit made in between was missing from the diff count. `checkout.refresh.request` now queues its own read after a refresh already running. This was the recurring `composer-diff-stat.spec.ts` failure in CI (`diffStat` stayed `null`): delaying the forge lookup by 3 s fails that spec every time without the queueing.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/session/checkout/checkout-session.test.ts --bail=1 -t "forces a github-inclusive snapshot"
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/workspace-git-service.test.ts --bail=1 -t "a refresh requested after a mutation waits for a new snapshot"
```

## rewind-e2e-short-chat

**the rewind e2e scrolls a chat of any length**

The official test scrolls more than 300 px up from the bottom before it rewinds. Its mock agent streams for ten seconds of wall time, so a slow machine writes fewer words, and the chat could have only 230 to 293 px to scroll. It failed 2 of 6 runs on `main` and once in CI. The test now shortens the window to 480 px before it scrolls, which adds 240 px of range. The shortest chat seen in six runs had 251 px at full height and 491 px after.

```bash
grep -q "setViewportSize({ width: 1280, height: 480 })" packages/app/e2e/browser/agent-message-rewind.spec.ts
```

## view-video

**every harness can watch a video file, and Codex sees what its hosted video tool would show**

Codex has no video code of its own. OpenAI's hosted `codex_apps` MCP server gives it `video_understanding.video_view`, but only on a ChatGPT sign-in, and it uploads the file. `view_video` has the same arguments and result as a Paseo tool, with `ffmpeg` on the host, so an agent routed through CLIProxyAPI needs no sign-in.

- For Codex the output copies `video_view`: a metadata block, `Frame at N seconds.` before each PNG, 10-second WAV pieces at 24 kHz mono after the frames they cover, 12 frames per page and a `next_cursor`. A frame is the one on screen at that time, and the first one inside the window when the window starts between two. On 2026-12-23 three looks at one film (1, 8 and 10 fps) gave the same labels in the same order, 176 of 176 frames pixel-identical, and matching sound.
- The Codex adapter keeps these frames, and those of the hosted tool, out of the chat, and the sound data out of the timeline.
- Other provider adapters put every tool-result image into the chat and do not pass sound on. Their agents get one labelled sheet and a transcript from CLIProxyAPI.
- The demuxer comes from the file's own bytes. Left to guess, `ffmpeg` accepts playlists, which can read other local files.
- Sheet labels are drawn with photon, because many `ffmpeg` builds lack `drawtext`.

The tests that decode video skip on a machine without `ffmpeg`.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/tools/video-tools.test.ts --bail=1
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/providers/codex/tool-call-mapper.test.ts --bail=1 -t "keeps mcp sound data out of tool output"
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/providers/codex-app-server-agent.test.ts --bail=1 -t "keeps the video frames of"
```

## transcribe-audio

**agents can transcribe WhatsApp voice notes, audio files, and video soundtracks through CLIProxyAPI**

`transcribe_audio` shares the host media demuxer checks and `ffmpeg` helpers from `agent/video/` and `agent/gateway/transcription.ts`. It accepts WhatsApp `.opus`/`.ogg`, `.m4a`, `.mp3`, `.wav`, `.aac`, `.flac`, `.webm`, `.amr`, and video containers (`.mp4`, `.mov`, `.mkv`, `.avi`), forwards optional `language`, converts formats CLIProxyAPI does not accept natively into mono WAV chunks, splits long or oversized files at `view_video`'s 600s window and 20 MiB upload limits with progress ticks, and returns duration plus timestamped segments. It is listed—and added to MCP instructions—only when CLIProxyAPI is configured, and composer drag-and-drop attaches `.opus`, `.ogg`, and `.m4a` files with host paths the agent can read on web and desktop.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/tools/audio-tools.test.ts packages/server/src/server/agent/tools/tool-registry.test.ts --bail=1
npm test --workspace=@getpaseo/app -- src/composer/attachments/drop.test.ts --bail=1
```

## live-voice

**voice mode can be a call with GPT Live, with GPT Realtime behind it**

Official voice mode transcribes a finished sentence, waits for the agent, and reads its `speak` calls aloud, so every reply waits for the slowest part and starting it reloads the agent. With `features.voiceMode.live` a live model does the talking through CLIProxyAPI and hands work to the agent as a message. [cliproxyapi.md](cliproxyapi.md#live-voice) has the protocol facts. It is off by default, and official voice mode is unchanged when it is off.

- The daemon is the WebRTC peer (`werift` and `opusscript`, both plain JavaScript and loaded on the first call), so the Gateway key stays on the host and the app keeps its one audio path.
- Live audio uses the format `pcm-stream`. The app joins those chunks without gaps, where official playback waits for each chunk to end. An older app plays the same chunks as PCM, with gaps.
- The agent keeps its session: no voice prompt, no `speak` tool.
- A quiet call is closed after 30 seconds and opened again on speech or when the agent has something to say, because ChatGPT counts silence against the plan. [Resting a quiet call](cliproxyapi.md#resting-a-quiet-call) has the rules. For this the local detector stays on with live voice, `createSession` of a detector takes `confirmMs`, and `voice_input_state` has an optional `isResting`, which older apps ignore.
- The detector's model is renamed into place after its first copy. A session that started during the copy loaded half a file, and that aborted the speech worker.
- `config-environment.ts` lets `PASEO_CLIPROXYAPI_*` through to the config loader. Without that, voice and dictation do not see a Gateway set by environment variables.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/voice-live --bail=1
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/session/voice/voice-session.test.ts packages/server/src/server/speech/speech-config-resolver.test.ts packages/server/src/server/config.test.ts --bail=1 -t "live voice"
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/speech/providers/local/worker-client.test.ts packages/server/src/server/speech/providers/local/sherpa/silero-vad-provider.test.ts --bail=1
npm test --workspace=@getpaseo/app -- src/voice/voice-runtime.test.ts src/audio/pcm/native-stream.test.ts --bail=1
```

## voice-stop-keeps-work

**ending voice mode leaves the agent's work running**

Official Paseo cancels the running agent before it turns voice mode off, because turning it off reloads the agent to take the voice prompt out. The user who hands work over by voice and hangs up expects it to go on. The app now only ends the call. A live call never changed the agent, so nothing else happens. After official voice mode the host waits until the run ends and restores the agent then; starting voice mode again before that drops the pending restore. Stop still stops the agent.

```bash
npm test --workspace=@getpaseo/app -- src/composer/input/state.test.ts --bail=1 -t "stopRealtimeVoice"
! grep -A8 "export async function stopRealtimeVoice" packages/app/src/composer/input/state.ts | grep -q cancelAgent
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/session/voice/voice-session.test.ts --bail=1 -t "running work alone|started again before the restore"
```

## plain-reference-own-repository

**`#123` in chat opens the fork's own pull request when the fork is `gh`'s default repository**

Official Paseo links a plain `#123` in a fork's checkout to the parent repository, where contributors' pull requests live. In a fork that has its own pull requests the link opens an unrelated one. `gh repo set-default` records the choice as `remote.origin.gh-resolved = base`, and `getReferenceRepository` in `github-service.ts` now follows it. Without that setting the parent still wins.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/services/github-service.test.ts --bail=1 -t "stays on the fork"
```

## git-trace-pid-same-tick

**the git trace records the process id even when a command starts and ends in the same tick**

`runGitCommand` saved the id in a promise that followed the `spawn` event. The proxy process launcher can deliver `spawn` and `close` together, so on a busy machine the trace settled first with `pid: null`, and `run-git-command-trace.integration.test.ts` failed in CI. The id is now saved in the `spawn` listener. Only the diagnostic trace was affected.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/utils/run-git-command-trace.integration.test.ts --bail=1
```

## collapse-punctuation-replies

**a reply whose text is only punctuation or whitespace never stays as the visible reply of a collapsed turn**

When an agent finishes a turn with `.` or whitespace, `findLastReplyIndex` in `packages/app/src/agent-stream/turn-collapse/model.ts` skips it so the last real reply stays visible and the `.` folds into the summary row. When the turn has no real reply, the summary row folds the entire turn including `.`. Replies with words, emojis, or Markdown images stay visible, and a turn still running is unchanged.

```bash
npm test --workspace=@getpaseo/app -- src/agent-stream/turn-collapse/model.test.ts --bail=1
```

## fetch-agent-reads-no-history

**the test that fetching one agent reads no full history ignores the cache warm-up's own read**

`agent-rpc-durability.e2e.test.ts` counts every `agentStorage.listAll()` in the daemon while it fetches one agent. The fork's cache warm-up lists the agents once after boot, in the background, and on a slow Windows runner that read landed inside the count. Holding the read back until that moment fails the official test every time. The test now leaves out reads that come from `agent-cache-warm`.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/daemon-e2e/agent-rpc-durability.e2e.test.ts --bail=1 -t "project record is gone"
```

## chat-find-filters

**chat find filters matches across user messages, agent-sent rows, and assistant replies**

`PaneFind` adds a filter menu behind the `chatFindFilters` host feature flag, backed by an optional `filters` object on `agent.timeline.search.request`. `searchTimeline` classifies `user_message` rows with `item.resume` or `isCacheWarmPrompt` and `agent_message` tool calls (`agentMessage.event === "message"`) under `agentMessages`, plain `user_message` rows under `myMessages`, and `assistant_message` rows under `assistantReplies`. `view.tsx` feeds `presentation.tail`/`head` to `ChatFind` and unfolds collapsed agent-message rows on reveal so matches in incoming agent messages can highlight on web and native.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/agent/chat-search/index.test.ts --bail=1
npm test --workspace=@getpaseo/app -- src/agent-stream/chat-find/model.test.ts --bail=1
```

## mcp-unarchive-tools

**MCP exposes unarchive_workspace, unarchive_agent, and includeArchived workspace listing**

`paseo-tools.ts` registers `unarchive_workspace` (`workspace.manage`, using `bootstrap.ts`'s `WorkspaceRecoveryService` pipeline and `unarchiveWorkspaceAgents` so deleted worktrees and workspace-archived agents restore identically to the app) and `unarchive_agent` (`workspace.write`, using `unarchiveAgentState`), and adds `includeArchived` to `list_workspaces` backed by `WorkspaceDirectory.queryWorkspaces` and `WorkspaceDiscoveryItemSchema.archivedAt`.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/workspace-directory.test.ts packages/server/src/server/agent/tools/tool-registry.test.ts --bail=1
```

## kimi-test-login-expiry

**The Kimi usage tests' login expires 15 minutes after the test starts**

Official's fixture carries a fixed `expires_at` of 1 January 2027 14:13 UTC. After that time `usage.ts` refuses the login before it calls Kimi, so four tests fail on every branch. Drop this section when official fixes its fixture.

```bash
npm test --workspace=@getpaseo/builtin-plugins -- kimi-usage-source/server/usage.test.ts --bail=1
```

## phone-calls

**an agent can ring the user on WhatsApp, and the live voice talks its questions through**

An agent's question waits in a chat until the user opens it. `call_user` rings them instead, within rules they set: off by default, no agent allowed at first, quiet hours, a daily limit. [phone-calls.md](phone-calls.md) has the design. Official files it touches:

- `agent-messages/envelope.ts` has a source `phone-call`, shown in the chat as the finished tool call `phone_call_result`. Queue entries from it travel as the user's, because apps reject a queue that names a sender they do not know.
- `session.ts`, `websocket-server.ts`, `bootstrap.ts` and `operation-permissions.ts` wire the `phone_calls.*` requests, which need `daemon.manage`, behind `features.phoneCalls`.
- `tool-metadata.ts` and `paseo-tools.ts` register `call_user`. It is offered while calls are off too, and refuses with the reason.
- `voice-dictation-rewrite.ts` and the judge of a call share `gateway/fast-text.ts`, which picks the small text model.
- `config-environment.ts` lets `PASEO_WHATSAPP_CALL_HELPER` through to the config loader.
- Two official tests changed. `settings-navigation.spec.ts` allows for a settings list one section longer. `daemon-restart-resume.e2e.test.ts` gives a resumed agent ten seconds to get its prompt, where the default of one failed on a busy Windows runner.
- The host settings have a section `calls`. `SettingsSelect` scrolls a list of more than twelve options: the 48 times of the quiet hours ran off the window.

```bash
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/phone-calls --bail=1
npx vitest run --config packages/server/vitest.config.ts packages/server/src/server/daemon-e2e/phone-calls.e2e.test.ts --bail=1
npm test --workspace=@getpaseo/app -- src/phone-calls --bail=1
```

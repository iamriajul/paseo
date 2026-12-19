import { randomUUID } from "node:crypto";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import type { Logger } from "pino";
import type {
  BrowserAutomationExecuteRequest,
  BrowserAutomationExecuteResponse,
} from "@getpaseo/protocol/browser-automation/rpc-schemas";
import type {
  ServerBrowserStatus,
  ServerBrowserTab as ServerBrowserTabInfo,
} from "@getpaseo/protocol/server-browser/rpc-schemas";
import {
  browserToolsFailure,
  type BrowserHostTarget,
  type BrowserToolsResponsePayload,
} from "../browser-tools/errors.js";

const SERVER_BROWSER_HOST_TARGET: BrowserHostTarget = {
  browserHostId: "server-browser",
  label: "Server browser",
  canOpenTabs: true,
};
import type { ChromiumExecutableResolution } from "./chromium-executable.js";
import { ServerBrowserUnavailableError, type CdpEvent } from "./cdp-connection.js";
import { TabVideoCapture } from "./tab-video.js";
import {
  executeAutomationCommand,
  type BrowserRegistry,
  type TabContents,
} from "./engine/service.js";
import { BrowserSnapshotEngine } from "./engine/snapshot-engine.js";
import { removeUploads, writeUploads, type UploadedFile } from "./file-uploads.js";
import { stripSnapshotTitle, windowTitleMark, type WindowTitleMark } from "./window-title.js";
import {
  ServerBrowserTab,
  type ServerBrowserViewport,
  type SuspendedTabRecord,
} from "./server-browser-tab.js";
import { SuspendedTabStore, type StoredSuspendedTab } from "./suspended-tab-store.js";
import {
  SERVER_BROWSER_ENGINE_TRAITS,
  startEngine,
  type DisplayPreference,
  type ServerBrowserEngineConfig,
  type ServerBrowserEngineKind,
} from "./engines.js";
import type {
  ChromiumCookie,
  ChromiumTarget,
  LaunchFn,
  SharedChromium,
} from "./shared-chromium.js";
import {
  originOf,
  withOriginPages,
  WorkspaceStorageStore,
  type LocalStorageItems,
  type WorkspaceStorageState,
} from "./workspace-storage-state.js";

export interface ServerBrowserLimits {
  /** Live tabs (a page loaded); suspended tabs do not count. */
  maxTabs: number;
  /** A workspace with no tabs saves its storage and closes its browser context after this long. */
  contextIdleMs: number;
  /** The shared Chromium exits after this long with no workspace context open. */
  browserIdleMs: number;
  /** A tab no agent command or viewer touched for this long is suspended: its page unloads. */
  tabIdleMs: number;
  /** Suspended tabs kept per host; past it the longest-unused one closes. */
  maxSuspendedTabs: number;
  /** A suspended tab nobody used for this long closes. */
  suspendedTabTtlMs: number;
  /** A workspace's storage is saved this long after one of its tabs navigates. */
  saveDelayMs: number;
  /** While a workspace has tabs, its storage is also saved this often (cookies set by fetch). */
  saveIntervalMs: number;
  /** How long a new tab waits for an Existing browser that went away in the last minute. */
  reattachWaitMs: number;
}

export const DEFAULT_SERVER_BROWSER_LIMITS: ServerBrowserLimits = {
  maxTabs: 8,
  contextIdleMs: 3 * 60_000,
  browserIdleMs: 2 * 60_000,
  tabIdleMs: 10 * 60_000,
  maxSuspendedTabs: 24,
  suspendedTabTtlMs: 7 * 24 * 60 * 60_000,
  saveDelayMs: 2_000,
  saveIntervalMs: 30_000,
  reattachWaitMs: 10_000,
};

export interface ServerBrowserHostOptions {
  serverId?: string;
  resolveWorkspaceRoot?: (id: string) => Promise<string | null>;
  paseoHome: string;
  logger: Logger;
  isEnabled: () => boolean;
  getConfiguredExecutable?: () => string | null | undefined;
  /** The engine the next browser start uses; Headless (light) when absent. */
  getEngine?: () => ServerBrowserEngineConfig;
  /** Managed Chrome's display; tests pass "xvfb" so no window opens on a real desktop. */
  display?: DisplayPreference;
  resolveExecutable?: () => Promise<ChromiumExecutableResolution>;
  launch?: LaunchFn;
  limits?: Partial<ServerBrowserLimits>;
  /** The workspace's name, for the title mark on an Existing browser's windows. */
  resolveWorkspaceName?: (workspaceId: string) => Promise<string | null>;
  now?: () => number;
}

type TabsListener = (tabs: ServerBrowserTabInfo[], status: ServerBrowserStatus) => void;

export class ServerBrowserLimitError extends Error {
  public constructor(maxTabs: number) {
    super(
      `The server browser already has ${maxTabs} open tabs, its limit. Close tabs you no longer need with browser_close_tab, then try again.`,
    );
    this.name = "ServerBrowserLimitError";
  }
}

interface WorkspaceContext {
  workspaceId: string;
  /** Null when the engine shares the browser's default context across workspaces. */
  browserContextId: string | null;
  chromium: SharedChromium;
  /** Last known localStorage per origin, including origins no tab has open now. */
  origins: Map<string, LocalStorageItems>;
  /** Origins a tab has shown since the last save; their storage may have changed. */
  touchedOrigins: Set<string>;
  lastSaved: string | null;
  saving: Promise<void>;
  saveTimer: ReturnType<typeof setTimeout> | null;
  disposed: boolean;
}

/** What an agent's browser_close_tab and a client's close get for a tab a user pinned. */
export const PINNED_TAB_CLOSE_REFUSAL =
  "The user pinned this tab in Paseo, so it cannot be closed. Leave it open, or ask the user to unpin it.";

const SHUTDOWN_SAVE_BUDGET_MS = 5_000;
/** How long shutdown spends suspending open tabs so they come back after the restart. */
const SHUTDOWN_SUSPEND_BUDGET_MS = 3_000;
/** A browser that went away this recently may be on its way back (its supervisor restarts it). */
const REATTACH_WINDOW_MS = 60_000;
const REATTACH_POLL_MS = 500;
/** Tabs that closed with the browser, still answered for so an agent knows to open a new one. */
const MAX_LOST_TABS = 200;
/** Window keeps the first engines build's file name, so its session cookies carry over. */
function sessionCookiesKey(config: ServerBrowserEngineConfig | null): string {
  return config?.chromeMode === "headless" ? "session-cookies-headless" : "session-cookies";
}

/**
 * The daemon's own browser: one headless Chromium for the whole host, one browser context per
 * workspace (cookies and storage apart, persisted per workspace by `workspace-storage-state.ts`),
 * tabs addressed by browserId, and the vendored desktop automation engine executing MCP browser
 * commands against them.
 */
export class ServerBrowserHost {
  private readonly tabs = new Map<string, ServerBrowserTab>();
  /** The startup restore of suspended tabs, while it runs; see whenRestored. */
  private restoring: Promise<void> | null = null;
  /** Tabs the browser took with it when it went away, by browserId. */
  private readonly lostTabs = new Set<string>();
  private browserLostAt: number | null = null;
  private chromium: Promise<SharedChromium> | null = null;
  private launchedChromium: SharedChromium | null = null;
  /** The tab-capture extension of the running Managed Chrome, loaded on the first video viewer. */
  private tabVideo: { chromium: SharedChromium; capture: Promise<TabVideoCapture> } | null = null;
  private runningEngine: ServerBrowserEngineKind | null = null;
  /** The running engine's whole config; the setting may already name the next one. */
  private runningEngineConfig: ServerBrowserEngineConfig | null = null;
  private readonly contexts = new Map<string, Promise<WorkspaceContext>>();
  private readonly closingContexts = new Map<string, Promise<void>>();
  private readonly clearing = new Set<string>();
  private readonly contextIdleTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private browserIdleTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly listeners = new Set<TabsListener>();
  private readonly snapshotEngine = new BrowserSnapshotEngine();
  private readonly limits: ServerBrowserLimits;
  private readonly now: () => number;
  private readonly registry: BrowserRegistry;
  private readonly serverId: string;
  private readonly store: WorkspaceStorageStore;
  private readonly managedChromeStore: WorkspaceStorageStore;
  private readonly suspendedStore: SuspendedTabStore;
  /** Suspended tabs reloading their page, by browserId. */
  private readonly waking = new Map<string, Promise<void>>();
  private readonly suspending = new Map<string, Promise<void>>();
  private nextContentsId = 1;
  private noSandbox = false;
  private unavailableReason: string | undefined;
  private notifyScheduled = false;
  private tabSweep: ReturnType<typeof setInterval> | null = null;
  private saveSweep: ReturnType<typeof setInterval> | null = null;
  private shuttingDown = false;

  public constructor(private readonly options: ServerBrowserHostOptions) {
    this.limits = { ...DEFAULT_SERVER_BROWSER_LIMITS, ...options.limits };
    this.now = options.now ?? Date.now;
    this.serverId = options.serverId ?? randomUUID();
    this.registry = this.createRegistry();
    this.store = new WorkspaceStorageStore(join(this.rootDir(), "storage"));
    this.managedChromeStore = new WorkspaceStorageStore(join(this.rootDir(), "chrome-session"));
    this.suspendedStore = new SuspendedTabStore(join(this.rootDir(), "suspended-tabs"));
  }

  public isEnabled(): boolean {
    return this.options.isEnabled();
  }

  public status(): ServerBrowserStatus {
    const kind = this.engineConfig().kind;
    return {
      enabled: this.isEnabled(),
      ...(this.unavailableReason ? { unavailableReason: this.unavailableReason } : {}),
      engine: {
        kind,
        sharedStorage: SERVER_BROWSER_ENGINE_TRAITS[kind].isolation === "shared",
      },
    };
  }

  public engineConfig(): ServerBrowserEngineConfig {
    return (
      this.options.getEngine?.() ?? {
        kind: "headless",
        ...(this.options.getConfiguredExecutable?.()
          ? { executablePath: this.options.getConfiguredExecutable()! }
          : {}),
      }
    );
  }

  public listTabs(): ServerBrowserTabInfo[] {
    return [...this.tabs.values()].filter((tab) => !tab.isClosed).map((tab) => tab.info());
  }

  public ownsTab(browserId: string): boolean {
    return this.tabs.has(browserId) || this.lostTabs.has(browserId);
  }

  public getTab(browserId: string): ServerBrowserTab | null {
    const tab = this.tabs.get(browserId);
    return tab && !tab.isClosed ? tab : null;
  }

  /** Tabs with a page loaded: the ones that cost memory and count toward the tab limit. */
  private liveTabs(): ServerBrowserTab[] {
    return [...this.tabs.values()].filter((tab) => !tab.isClosed && !tab.isSuspended);
  }

  /** The shared Chromium's process id, while it runs. */
  public browserPid(): number | undefined {
    return this.launchedChromium?.isAlive ? this.launchedChromium.pid : undefined;
  }

  /** Workspaces whose browser context is open. */
  public openContextIds(): string[] {
    return [...this.contexts.keys()];
  }

  public subscribe(listener: TabsListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** Runs one MCP browser command against the server browser. */
  public async execute(
    request: BrowserAutomationExecuteRequest,
  ): Promise<BrowserToolsResponsePayload> {
    try {
      if (!request.workspaceId?.trim() && request.command.command !== "new_tab") {
        return browserToolsFailure({
          requestId: request.requestId,
          code: "browser_denied",
          message: "Server browser commands require a workspace.",
        });
      }
      return await this.executeCommand(request);
    } catch (error) {
      return commandFailure(request.requestId, error);
    }
  }

  private async executeCommand(
    request: BrowserAutomationExecuteRequest,
  ): Promise<BrowserToolsResponsePayload> {
    if (request.command.command === "new_tab") {
      const workspaceId = request.workspaceId;
      if (!workspaceId) {
        return browserToolsFailure({
          requestId: request.requestId,
          code: "browser_unsupported",
          message: "Cannot create a server browser tab without a workspace context.",
        });
      }
      const url = request.command.args.url ?? "about:blank";
      try {
        const { tab, suspended } = await this.openTabMakingRoom({
          workspaceId,
          url,
          openedBy: "agent",
        });
        return {
          requestId: request.requestId,
          ok: true,
          result: {
            command: "new_tab",
            browserId: tab.browserId,
            workspaceId,
            url: tab.currentUrl,
            browserHost: SERVER_BROWSER_HOST_TARGET,
          },
          ...(suspended.length > 0 ? { notice: roomNotice(this.limits.maxTabs, suspended) } : {}),
        };
      } catch (error) {
        return commandFailure(request.requestId, error);
      }
    }
    const browserId = "browserId" in request.command.args ? request.command.args.browserId : null;
    if (browserId && !this.tabs.has(browserId) && this.lostTabs.has(browserId)) {
      return browserToolsFailure({
        requestId: request.requestId,
        code: "browser_tab_closed",
        message: `Browser tab ${browserId} closed when the server browser stopped. Open a new tab with browser_new_tab.`,
      });
    }
    const tab = browserId ? this.tabs.get(browserId) : undefined;
    if (tab && tab.workspaceId !== request.workspaceId)
      return browserToolsFailure({
        requestId: request.requestId,
        code: "browser_tab_not_found",
        message: "No browser tab found in this workspace.",
      });
    tab?.touch();
    const notice = request.command.command === "close_tab" ? undefined : await this.prepareTab(tab);
    const response = await this.dispatchTabCommand(request);
    return this.finishResponse(response, tab, notice);
  }

  private async dispatchTabCommand(request: BrowserAutomationExecuteRequest) {
    return (
      (await this.executeHostCommand(request)) ??
      (await executeAutomationCommand(
        request,
        this.registry,
        {
          serverId: this.serverId,
          uploadRoot:
            request.command.command === "upload" && request.workspaceId
              ? ((await this.options.resolveWorkspaceRoot?.(request.workspaceId)) ?? null)
              : null,
        },
        {
          snapshotEngine: this.snapshotEngine,
        },
      ))
    );
  }

  /** What the host adds to a command's answer: titles unmarked, suspended tabs, the notice. */
  private finishResponse(
    response: BrowserAutomationExecuteResponse["payload"] | BrowserToolsResponsePayload,
    tab: ServerBrowserTab | undefined,
    notice: string | undefined,
  ): BrowserToolsResponsePayload {
    // The snapshot's root names the page by its document.title, which carries the window mark.
    const mark = tab?.titleMark;
    if (mark && response.ok && response.result.command === "snapshot") {
      response.result.snapshot = stripSnapshotTitle(response.result.snapshot, mark);
    }
    if (response.ok && response.result.command === "list_tabs") {
      const result = {
        ...response.result,
        tabs: response.result.tabs.map((info) => ({
          ...info,
          ...(this.tabs.get(info.browserId)?.isSuspended ? { suspended: true } : {}),
          browserHost: SERVER_BROWSER_HOST_TARGET,
        })),
      };
      return {
        ...response,
        result,
        ...(notice ? { notice } : {}),
      };
    }
    const base = response as BrowserToolsResponsePayload;
    return notice ? { ...base, notice } : base;
  }

  /**
   * Reloads a suspended tab before an agent's command and returns what the agent must be told:
   * the page is new, so its in-page state and earlier refs are gone. Throws when it cannot reload.
   */
  private async prepareTab(tab: ServerBrowserTab | undefined): Promise<string | undefined> {
    if (!tab) return undefined;
    if (tab.isSuspended) return this.wakeForCommand(tab);
    // A viewer may already have started a wake. Wait for the page and scroll position.
    await this.waking.get(tab.browserId)?.catch(() => {});
    return undefined;
  }

  private async wakeForCommand(tab: ServerBrowserTab): Promise<string> {
    const url = tab.currentUrl;
    await this.wakeTab(tab);
    return `Note: browser tab ${tab.browserId} sat unused, so the server browser suspended it to free memory, and this command reloaded its page at ${url}. Anything the site did not save is gone (form input, in-page state), and @e refs from earlier snapshots are stale: take a new snapshot before using refs.`;
  }

  private async workspaceName(workspaceId: string): Promise<string | null> {
    try {
      return (await this.options.resolveWorkspaceName?.(workspaceId)) ?? null;
    } catch (error) {
      this.options.logger.warn({ err: error, workspaceId }, "Server browser: no workspace name");
      return null;
    }
  }

  /** The commands the desktop engine leaves to its app runtime; here the host owns the tab. */
  private async executeHostCommand(
    request: BrowserAutomationExecuteRequest,
  ): Promise<BrowserToolsResponsePayload | null> {
    const { command, requestId } = request;
    if (command.command !== "close_tab" && command.command !== "resize") return null;
    const tab = this.tabs.get(command.args.browserId);
    if (!tab || (request.workspaceId && tab.workspaceId !== request.workspaceId)) {
      return browserToolsFailure({
        requestId,
        code: "browser_tab_not_found",
        message: `No browser tab found for ID: ${command.args.browserId}`,
      });
    }
    if (command.command === "close_tab") {
      if (tab.pinned) {
        return browserToolsFailure({
          requestId,
          code: "browser_denied",
          message: PINNED_TAB_CLOSE_REFUSAL,
        });
      }
      await this.closeTab(tab.browserId);
      return { requestId, ok: true, result: { command: "close_tab", browserId: tab.browserId } };
    }
    await tab.setViewport({
      width: command.args.width,
      height: command.args.height,
      mobile: false,
    });
    return {
      requestId,
      ok: true,
      result: {
        command: "resize",
        browserId: tab.browserId,
        width: command.args.width,
        height: command.args.height,
      },
    };
  }

  public async openTab(params: OpenTabParams): Promise<ServerBrowserTab> {
    return (await this.openTabMakingRoom(params)).tab;
  }

  /**
   * Opens a tab; at the tab limit it first suspends the live tab used longest ago that nobody
   * watches, and says which. With every live tab watched it fails as before.
   */
  private async openTabMakingRoom(
    params: OpenTabParams,
  ): Promise<{ tab: ServerBrowserTab; suspended: ServerBrowserTab[] }> {
    if (!this.isEnabled()) throw new Error("The server browser is turned off on this host.");
    assertNavigableUrl(params.url);
    const suspended = await this.makeRoom(null);
    this.cancelContextIdle(params.workspaceId);
    const context = await this.ensureContext(params.workspaceId);
    const titleMark =
      this.runningEngine === "existing"
        ? windowTitleMark(await this.workspaceName(params.workspaceId))
        : null;
    const target = await context.chromium.createTarget(context.browserContextId ?? undefined);
    const tab = this.addTab({
      browserId: params.browserId ?? randomUUID(),
      workspaceId: params.workspaceId,
      target,
      openedBy: params.openedBy,
      ...(params.viewport ? { viewport: params.viewport } : {}),
      ...(titleMark ? { titleMark } : {}),
    });
    try {
      await tab.initialize();
      if (params.url !== "about:blank") await tab.loadFirstPage(params.url);
    } catch (error) {
      this.options.logger.warn({ err: error, url: params.url }, "Server browser tab load failed");
    }
    this.scheduleNotify();
    return { tab, suspended };
  }

  private addTab(params: {
    browserId: string;
    workspaceId: string;
    /** Null for a suspended tab read back from disk. */
    target: ChromiumTarget | null;
    suspended?: SuspendedTabRecord;
    openedBy: "agent" | "user";
    viewport?: ServerBrowserViewport;
    titleMark?: WindowTitleMark;
    openerBrowserId?: string;
  }): ServerBrowserTab {
    const { target, workspaceId } = params;
    const tab: ServerBrowserTab = new ServerBrowserTab({
      browserId: params.browserId,
      workspaceId,
      contentsId: this.nextContentsId++,
      target: target
        ? { targetId: target.targetId, sessionId: target.sessionId, connection: target.connection }
        : null,
      ...(params.suspended ? { suspended: params.suspended } : {}),
      onWake: () => this.wakeTab(tab),
      openedBy: params.openedBy,
      ...(params.viewport ? { viewport: params.viewport } : {}),
      ...(params.titleMark ? { titleMark: params.titleMark } : {}),
      ...(params.openerBrowserId ? { openerBrowserId: params.openerBrowserId } : {}),
      onChange: () => this.scheduleNotify(),
      onNavigated: (url) => void this.onTabNavigated(workspaceId, url),
      videoCapture: () => this.videoCapture(),
      onVideoError: (message) =>
        this.options.logger.warn({ message }, "Server browser video failed; back to JPEG"),
      onVideoPlan: (encodes) =>
        this.options.logger.debug(
          { browserId: params.browserId, encodes },
          "Server browser video encodes",
        ),
      now: this.now,
    });
    this.tabs.set(tab.browserId, tab);
    this.cancelContextIdle(workspaceId);
    this.ensureSweeps();
    return tab;
  }

  /**
   * A page one of our tabs opened (window.open, a target=_blank link) becomes a tab of the same
   * workspace, at its opener's size, so clients can show it. Past the tab limit it is closed.
   */
  private async adoptPopup(popup: { targetId: string; openerId: string }): Promise<void> {
    const opener = this.findTabByTarget(popup.openerId);
    const chromium = this.launchedChromium;
    if (!opener || !chromium?.isAlive) return;
    if (this.liveTabs().length >= this.limits.maxTabs) {
      await chromium.closeTarget(popup.targetId);
      opener.warn(
        `A popup was closed: the server browser already has ${this.limits.maxTabs} open tabs.`,
      );
      return;
    }
    try {
      const target = await chromium.attachTarget(popup.targetId);
      const tab = this.addTab({
        browserId: randomUUID(),
        workspaceId: opener.workspaceId,
        target,
        openedBy: opener.openedBy,
        viewport: opener.currentViewport,
        ...(opener.titleMark ? { titleMark: opener.titleMark } : {}),
        openerBrowserId: opener.browserId,
      });
      await tab.initialize();
      const { targetInfo } = (await target.connection.send("Target.getTargetInfo", {
        targetId: popup.targetId,
      })) as { targetInfo: { url: string; title: string } };
      tab.updateTargetInfo(targetInfo);
    } catch (error) {
      this.options.logger.warn({ err: error }, "Server browser: popup not adopted");
    }
    this.scheduleNotify();
  }

  /** A viewer's files for a tab's file chooser: written on this host, then set on the input. */
  public async answerFileChooser(
    browserId: string,
    chooserId: string,
    files: readonly UploadedFile[],
  ): Promise<void> {
    const tab = this.getTab(browserId);
    if (!tab) throw new Error(`No server browser tab ${browserId}`);
    const paths = files.length > 0 ? await writeUploads(this.uploadsDir(), browserId, files) : [];
    await tab.answerFileChooser(chooserId, paths);
  }

  private uploadsDir(): string {
    return join(this.rootDir(), "uploads");
  }

  /**
   * Pins or unpins a tab for every client. A pinned tab still suspends when idle, but the
   * suspended-tab cap and age never close it and an agent cannot close it.
   */
  public async setTabPinned(browserId: string, pinned: boolean): Promise<void> {
    const tab = this.tabs.get(browserId);
    if (!tab) throw new Error(`No server browser tab ${browserId}`);
    tab.setPinned(pinned);
    if (tab.isSuspended) await this.persistSuspended(tab);
    if (!pinned) this.trimSuspendedTabs();
  }

  public async closeTab(browserId: string): Promise<void> {
    const tab = this.tabs.get(browserId);
    if (!tab) return;
    this.tabs.delete(browserId);
    const targetId = tab.isSuspended ? null : tab.cdpTargetId;
    tab.dispose();
    void this.suspendedStore.remove(browserId).catch(() => {});
    if (targetId) await this.closeTarget(targetId);
    void removeUploads(this.uploadsDir(), browserId).catch(() => {});
    this.afterTabRemoved(tab.workspaceId);
  }

  private async closeTarget(targetId: string): Promise<void> {
    const chromium = this.launchedChromium;
    // Headed Chrome left without a window can quit on its own; keep its session cookies first.
    if (
      chromium?.isAlive &&
      this.runningEngine === "managed-chrome" &&
      this.liveTabs().length === 0
    ) {
      await this.saveSessionCookies(chromium);
    }
    if (chromium?.isAlive) await chromium.closeTarget(targetId);
  }

  /**
   * Unloads an idle tab's page and keeps the tab: its URL, title, size, scroll position and a
   * frame of the page stay (in memory and on disk), its target closes. A viewer or a command
   * reloads it (wakeTab). Skipped when someone watches or used the tab while it was captured.
   */
  public suspendTab(browserId: string): Promise<void> {
    const pending = this.suspending.get(browserId) ?? this.waking.get(browserId);
    if (pending) return pending;
    const work = this.suspendNow(browserId).finally(() => this.suspending.delete(browserId));
    this.suspending.set(browserId, work);
    return work;
  }

  private async suspendNow(browserId: string): Promise<void> {
    const tab = this.tabs.get(browserId);
    if (!tab || tab.isClosed || tab.isSuspended || tab.viewerCount > 0) return;
    const usedAt = tab.lastUsedAt;
    const suspension = await tab.captureSuspension();
    const current = this.tabs.get(browserId) === tab && !tab.isClosed && !tab.isSuspended;
    if (!current || tab.viewerCount > 0 || tab.lastUsedAt !== usedAt) return;
    const targetId = tab.cdpTargetId;
    tab.suspend(suspension);
    this.options.logger.info({ browserId, url: tab.currentUrl }, "Server browser tab suspended");
    await this.closeTarget(targetId);
    // Headed Chrome quits by itself a moment after its last window closes, and a viewer arriving
    // meanwhile would find it dying; it goes now, and the next wake starts it again.
    const config = this.runningEngineConfig;
    if (
      config?.kind === "managed-chrome" &&
      config.chromeMode !== "headless" &&
      this.liveTabs().length === 0
    ) {
      await this.closeChromium();
    }
    void removeUploads(this.uploadsDir(), browserId).catch(() => {});
    await this.persistSuspended(tab);
    this.trimSuspendedTabs();
    this.afterTabRemoved(tab.workspaceId);
  }

  private async persistSuspended(tab: ServerBrowserTab): Promise<void> {
    const suspension = tab.suspendedState;
    if (!suspension) return;
    const { title, favicon } = tab.info();
    await this.suspendedStore
      .save({
        browserId: tab.browserId,
        workspaceId: tab.workspaceId,
        openedBy: tab.openedBy,
        url: tab.currentUrl,
        title,
        ...(favicon ? { favicon } : {}),
        viewport: tab.currentViewport,
        ...(tab.openerBrowserId ? { openerBrowserId: tab.openerBrowserId } : {}),
        ...(tab.pinned ? { pinned: true } : {}),
        createdAt: tab.createdAt,
        lastUsedAt: tab.lastUsedAt,
        suspension,
      })
      .catch((error) => {
        this.options.logger.warn({ err: error }, "Server browser: suspended tab not saved");
      });
    // Closed or woken while the file was written: it must not come back after a restart.
    if (this.tabs.get(tab.browserId) !== tab || !tab.isSuspended) {
      await this.suspendedStore.remove(tab.browserId).catch(() => {});
    }
  }

  /** Reloads a suspended tab's page; concurrent callers share one reload. */
  public wakeTab(tab: ServerBrowserTab): Promise<void> {
    const pending = this.waking.get(tab.browserId);
    if (pending) return pending;
    const work = (async () => {
      // A suspend still capturing finishes (or gives up) first.
      await this.suspending.get(tab.browserId)?.catch(() => {});
      await this.wakeNow(tab);
    })().finally(() => this.waking.delete(tab.browserId));
    this.waking.set(tab.browserId, work);
    return work;
  }

  private async wakeNow(tab: ServerBrowserTab): Promise<void> {
    const suspension = tab.suspendedState;
    if (!suspension || tab.isClosed) return;
    if (!this.isEnabled()) throw new Error("The server browser is turned off on this host.");
    // Read now: the new target reports its about:blank, which would replace the tab's URL.
    const url = tab.currentUrl;
    await this.makeRoom(tab);
    this.cancelContextIdle(tab.workspaceId);
    const context = await this.ensureContext(tab.workspaceId);
    const target = await context.chromium.createTarget(context.browserContextId ?? undefined);
    if (tab.isClosed || this.tabs.get(tab.browserId) !== tab) {
      await context.chromium.closeTarget(target.targetId);
      return;
    }
    tab.rebind(target, { videoAfterLoad: true });
    tab.touch();
    this.ensureSweeps();
    // Awaited, so a later suspend's save cannot land before this removal.
    await this.suspendedStore.remove(tab.browserId).catch(() => {});
    this.options.logger.info({ browserId: tab.browserId }, "Server browser tab woke");
    try {
      await tab.initialize();
      if (/^https?:/.test(url)) await tab.loadFirstPage(url, { untilLoad: true });
      await tab.restoreScroll(suspension.scroll);
    } catch (error) {
      this.options.logger.warn({ err: error, url }, "Server browser tab reload failed");
    } finally {
      tab.startVideo();
      tab.dropStillFrame();
      tab.touch();
      this.scheduleNotify();
    }
  }

  /**
   * Room for one more live tab (a new one, or `waking`): the live tabs used longest ago that
   * nobody watches are suspended, and returned. With every live tab watched it fails.
   */
  private async makeRoom(waking: ServerBrowserTab | null): Promise<ServerBrowserTab[]> {
    const suspended: ServerBrowserTab[] = [];
    while (this.liveTabs().length >= this.limits.maxTabs) {
      const idle = this.liveTabs()
        .filter((tab) => tab !== waking && tab.viewerCount === 0 && !this.waking.has(tab.browserId))
        .sort((a, b) => a.lastUsedAt - b.lastUsedAt)[0];
      if (!idle) throw new ServerBrowserLimitError(this.limits.maxTabs);
      await this.suspendTab(idle.browserId);
      if (!idle.isSuspended && !idle.isClosed) {
        throw new ServerBrowserLimitError(this.limits.maxTabs);
      }
      suspended.push(idle);
    }
    return suspended;
  }

  /** Past the cap, the suspended tabs used longest ago close. Pinned tabs neither close nor count. */
  private trimSuspendedTabs(): void {
    const suspended = [...this.tabs.values()]
      .filter((tab) => tab.isSuspended && !tab.isClosed && !tab.pinned)
      .sort((a, b) => b.lastUsedAt - a.lastUsedAt);
    for (const tab of suspended.slice(this.limits.maxSuspendedTabs)) {
      void this.closeTab(tab.browserId);
    }
  }

  /**
   * Suspended tabs saved before the daemon last stopped come back as suspended tabs, with the
   * same browserIds. Run once at startup; a host turned off drops them.
   */
  public loadSuspendedTabs(): Promise<void> {
    const work = this.restoreSuspendedTabs();
    this.restoring = work.catch(() => {});
    return work;
  }

  /**
   * Resolves once the startup restore has finished, failed or never started. A client's tab list
   * waits for it: a list missing the restored tabs reads to the client as those tabs having ended,
   * and it would drop them, pins included, while the host keeps them.
   */
  public whenRestored(): Promise<void> {
    return this.restoring ?? Promise.resolve();
  }

  private async restoreSuspendedTabs(): Promise<void> {
    if (!this.isEnabled()) {
      await this.suspendedStore.clear().catch(() => {});
      return;
    }
    const cutoff = this.now() - this.limits.suspendedTabTtlMs;
    const stored = await this.suspendedStore.loadAll();
    const fresh = stored
      .filter((tab) => !tab.pinned && tab.lastUsedAt >= cutoff && !this.tabs.has(tab.browserId))
      .sort((a, b) => b.lastUsedAt - a.lastUsedAt);
    const pinned = stored.filter((tab) => tab.pinned && !this.tabs.has(tab.browserId));
    const kept = [...pinned, ...fresh.slice(0, this.limits.maxSuspendedTabs)];
    for (const dropped of stored.filter((tab) => !kept.includes(tab))) {
      if (!this.tabs.has(dropped.browserId)) await this.suspendedStore.remove(dropped.browserId);
    }
    const marked = this.engineConfig().kind === "existing";
    for (const record of kept) {
      const titleMark = marked
        ? windowTitleMark(await this.workspaceName(record.workspaceId))
        : null;
      this.addSuspendedTab(record, titleMark);
    }
    if (kept.length > 0) {
      this.options.logger.info({ tabs: kept.length }, "Server browser: suspended tabs restored");
      this.scheduleNotify();
    }
  }

  private addSuspendedTab(record: StoredSuspendedTab, titleMark: WindowTitleMark | null): void {
    const tab = this.addTab({
      browserId: record.browserId,
      workspaceId: record.workspaceId,
      target: null,
      suspended: record,
      openedBy: record.openedBy,
      viewport: record.viewport,
      ...(titleMark ? { titleMark } : {}),
      ...(record.openerBrowserId ? { openerBrowserId: record.openerBrowserId } : {}),
    });
    if (record.pinned) tab.setPinned(true);
  }

  /**
   * Open tabs are suspended on the way down, so the restarted daemon shows them where they were.
   * Bounded: a page too slow to capture is left out.
   */
  private async suspendAllForShutdown(): Promise<void> {
    const tabs = this.liveTabs();
    if (tabs.length === 0) return;
    await withTimeout(
      Promise.all(
        tabs.map(async (tab) => {
          const suspension = await tab.captureSuspension();
          if (tab.isClosed) return;
          tab.suspend(suspension);
          await this.persistSuspended(tab);
        }),
      ),
      SHUTDOWN_SUSPEND_BUDGET_MS,
    );
  }

  /** Wipes a workspace's storage; open tabs come back at their URLs with the same browserIds. */
  public async clearWorkspaceData(workspaceId: string): Promise<void> {
    if (this.isolationOfRunningEngine() === "shared") {
      throw new Error(
        "This engine keeps one browser profile for every workspace, so there is no workspace data to clear. Sign out in the page, or clear data in that browser.",
      );
    }
    // A suspended tab has no page in the context; it reloads into the new one when used.
    const reopen = this.liveTabs()
      .filter((tab) => tab.workspaceId === workspaceId)
      .map((tab) => ({ url: tab.currentUrl, tab }));
    this.clearing.add(workspaceId);
    try {
      for (const entry of reopen) entry.tab.markClosed();
      await this.closeContext(workspaceId, { save: false });
      await this.store.remove(workspaceId);
      if (reopen.length === 0) return;
      const context = await this.ensureContext(workspaceId);
      for (const entry of reopen) {
        const target = await context.chromium.createTarget(context.browserContextId ?? undefined);
        entry.tab.rebind(target);
        await entry.tab.initialize();
        if (/^https?:/.test(entry.url)) await entry.tab.loadFirstPage(entry.url).catch(() => {});
      }
    } finally {
      this.clearing.delete(workspaceId);
      this.scheduleNotify();
    }
  }

  public async shutdown(): Promise<void> {
    this.shuttingDown = true;
    this.stopSweeps();
    if (this.isEnabled()) await this.suspendAllForShutdown();
    await this.closeEverything();
    await rm(this.uploadsDir(), { recursive: true, force: true }).catch(() => {});
    this.listeners.clear();
  }

  /** The switch went off (or the engine changed): save storage, close every tab, tell viewers. */
  public async disable(): Promise<void> {
    await this.closeEverything();
    await this.suspendedStore.clear().catch(() => {});
    this.scheduleNotify();
  }

  public notifyStatusChanged(): void {
    this.scheduleNotify();
  }

  /** Saves the workspace's cookies and localStorage now. Skips the write when nothing changed. */
  public saveWorkspaceStorage(workspaceId: string): Promise<void> {
    const pending = this.contexts.get(workspaceId);
    if (!pending) return Promise.resolve();
    return pending.then(
      (context) => this.saveContext(context),
      () => {},
    );
  }

  private async closeEverything(): Promise<void> {
    for (const tab of this.tabs.values()) tab.dispose();
    this.tabs.clear();
    for (const timer of this.contextIdleTimers.values()) clearTimeout(timer);
    this.contextIdleTimers.clear();
    // Saving needs the browser; give it a bounded time so a wedged page cannot stall shutdown.
    await withTimeout(
      Promise.all(
        [...this.contexts.keys()].map((workspaceId) =>
          this.closeContext(workspaceId, { save: true }),
        ),
      ),
      SHUTDOWN_SAVE_BUDGET_MS,
    );
    await this.closeChromium();
  }

  private async ensureContext(workspaceId: string): Promise<WorkspaceContext> {
    const existing = this.contexts.get(workspaceId);
    if (existing) {
      const context = await existing.catch(() => null);
      if (context && !context.disposed && context.chromium.isAlive) return context;
      if (this.contexts.get(workspaceId) === existing) this.contexts.delete(workspaceId);
    }
    const creating = this.createContext(workspaceId);
    this.contexts.set(workspaceId, creating);
    creating.catch(() => {
      if (this.contexts.get(workspaceId) === creating) this.contexts.delete(workspaceId);
    });
    return creating;
  }

  private async createContext(workspaceId: string): Promise<WorkspaceContext> {
    // A context still saving on its way out must finish before this one reads the file.
    await this.closingContexts.get(workspaceId);
    const chromium = await this.ensureChromium();
    this.cancelBrowserIdle();
    const isolated = this.isolationOfRunningEngine() === "context";
    const browserContextId = isolated ? await chromium.createContext() : null;
    const context: WorkspaceContext = {
      workspaceId,
      browserContextId,
      chromium,
      origins: new Map(),
      touchedOrigins: new Set(),
      lastSaved: null,
      saving: Promise.resolve(),
      saveTimer: null,
      disposed: false,
    };
    if (!browserContextId) return context;
    const state = await this.store.load(workspaceId);
    if (state) await this.restoreContext(context, browserContextId, state);
    return context;
  }

  private async restoreContext(
    context: WorkspaceContext,
    browserContextId: string,
    state: WorkspaceStorageState,
  ): Promise<void> {
    const { chromium, workspaceId } = context;
    await chromium.setCookies(browserContextId, state.cookies).catch((error) => {
      this.options.logger.warn({ err: error, workspaceId }, "Server browser: cookies not restored");
    });
    const origins = Object.entries(state.origins).filter(([, items]) => items.length > 0);
    for (const [origin, items] of origins) context.origins.set(origin, items);
    if (origins.length > 0) {
      await withOriginPages({
        chromium,
        browserContextId,
        run: async (page) => {
          for (const [origin, items] of origins) {
            await page.open(origin);
            await page.writeLocalStorage(items);
          }
        },
      }).catch((error) => {
        this.options.logger.warn(
          { err: error, workspaceId },
          "Server browser: localStorage not restored",
        );
      });
    }
    context.lastSaved = serializeState(context, state.cookies);
  }

  private saveContext(context: WorkspaceContext): Promise<void> {
    if (context.saveTimer) clearTimeout(context.saveTimer);
    context.saveTimer = null;
    // One save at a time per workspace; a later one reads what the earlier one left.
    context.saving = context.saving.then(() =>
      this.writeContext(context).catch((error) => {
        this.options.logger.warn(
          { err: error, workspaceId: context.workspaceId },
          "Server browser: storage not saved",
        );
      }),
    );
    return context.saving;
  }

  private async writeContext(context: WorkspaceContext): Promise<void> {
    const { chromium, browserContextId } = context;
    // A shared default context belongs to the browser's own profile, which persists itself.
    if (context.disposed || !chromium.isAlive || !browserContextId) return;
    const cookies = await chromium.getCookies(browserContextId);
    // A suspended tab's origin is read from a hidden page, as one a tab left is.
    const tabs = this.liveTabs().filter((tab) => tab.workspaceId === context.workspaceId);
    const read = new Set<string>();
    const stillOpen = new Set<string>();
    for (const tab of tabs) {
      const origin = originOf(tab.currentUrl);
      if (origin) stillOpen.add(origin);
      const storage = await tab.readLocalStorage();
      if (!storage) continue;
      read.add(storage.origin);
      setOrigin(context, storage.origin, storage.items);
    }
    // An origin a tab left since the last save, or whose tab was too busy to answer: a hidden
    // page reads it. One that fails keeps its last snapshot and is tried again next save.
    const unread = new Set([...context.touchedOrigins, ...stillOpen].filter((o) => !read.has(o)));
    if (unread.size > 0) {
      await withOriginPages({
        chromium,
        browserContextId,
        run: async (page) => {
          for (const origin of unread) {
            try {
              await page.open(origin);
              setOrigin(context, origin, await page.readLocalStorage());
              unread.delete(origin);
            } catch {}
          }
        },
      }).catch(() => {});
    }
    context.touchedOrigins = new Set([...stillOpen, ...unread]);
    const serialized = serializeState(context, cookies);
    if (serialized === context.lastSaved) return;
    await this.store.save(context.workspaceId, serialized);
    context.lastSaved = serialized;
  }

  private scheduleSave(context: WorkspaceContext): void {
    if (context.saveTimer) clearTimeout(context.saveTimer);
    context.saveTimer = setTimeout(() => {
      context.saveTimer = null;
      void this.saveContext(context);
    }, this.limits.saveDelayMs);
    context.saveTimer.unref?.();
  }

  /** Saves (unless the data is being cleared) and disposes a workspace's context. */
  private closeContext(workspaceId: string, options: { save: boolean }): Promise<void> {
    this.cancelContextIdle(workspaceId);
    const pending = this.contexts.get(workspaceId);
    if (!pending) return this.closingContexts.get(workspaceId) ?? Promise.resolve();
    this.contexts.delete(workspaceId);
    const closing = (async () => {
      const context = await pending.catch(() => null);
      if (!context) return;
      if (options.save) await this.saveContext(context);
      else await context.saving;
      context.disposed = true;
      if (context.saveTimer) clearTimeout(context.saveTimer);
      if (context.browserContextId) {
        await context.chromium.disposeContext(context.browserContextId);
      }
    })().finally(() => {
      if (this.closingContexts.get(workspaceId) === closing) {
        this.closingContexts.delete(workspaceId);
      }
      if (this.contexts.size === 0 && !this.shuttingDown) this.scheduleBrowserIdle();
    });
    this.closingContexts.set(workspaceId, closing);
    return closing;
  }

  private async ensureChromium(): Promise<SharedChromium> {
    const existing = this.chromium;
    if (existing) {
      const chromium = await existing.catch(() => null);
      if (chromium?.isAlive) return chromium;
      if (this.chromium === existing) this.chromium = null;
    }
    const launching = this.launchChromium();
    this.chromium = launching;
    launching.catch(() => {
      if (this.chromium === launching) this.chromium = null;
    });
    return launching;
  }

  private async launchChromium(): Promise<SharedChromium> {
    const config = this.engineConfig();
    const startedAt = this.now();
    let started: SharedChromium | null = null;
    try {
      started = await this.waitingForReturn(config, () =>
        startEngine({
          config,
          paseoHome: this.options.paseoHome,
          noSandbox: this.noSandbox,
          ...(this.options.launch ? { launch: this.options.launch } : {}),
          ...(this.options.resolveExecutable
            ? { resolveExecutable: this.options.resolveExecutable }
            : {}),
          ...(this.options.display ? { display: this.options.display } : {}),
          onWarning: (message) => this.options.logger.warn(`Server browser: ${message}`),
          events: {
            onEvent: (event) => this.routeEvent(event),
            onTargetInfo: (info) => this.findTabByTarget(info.targetId)?.updateTargetInfo(info),
            onTargetDestroyed: (targetId) => this.onTargetDestroyed(targetId),
            onPopup: (popup) => void this.adoptPopup(popup),
            onExit: () => this.onChromiumExit(started),
          },
        }),
      );
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.unavailableReason =
        config.kind === "existing" ? message : `Chromium failed to start: ${message}`;
      this.scheduleNotify();
      throw error;
    }
    const chromium = started;
    if (config.kind === "managed-chrome") await this.restoreSessionCookies(chromium, config);
    if (chromium.isOwned && !chromium.sandboxed && !this.noSandbox) {
      this.noSandbox = true;
      this.options.logger.warn(
        "Server browser: Chromium has no usable sandbox on this host; running it with --no-sandbox",
      );
    }
    this.unavailableReason = undefined;
    this.launchedChromium = chromium;
    this.runningEngine = config.kind;
    this.runningEngineConfig = config;
    this.options.logger.info(
      { engine: config.kind, pid: chromium.pid, ms: this.now() - startedAt },
      "Server browser started",
    );
    return chromium;
  }

  /**
   * An Existing browser that went away a moment ago is usually being restarted by whatever runs
   * it, which takes a few seconds; a new tab waits for it instead of failing in the gap.
   */
  private async waitingForReturn(
    config: ServerBrowserEngineConfig,
    start: () => Promise<SharedChromium>,
  ): Promise<SharedChromium> {
    const lostAt = this.browserLostAt;
    const recentlyLost = lostAt !== null && Date.now() - lostAt < REATTACH_WINDOW_MS;
    const deadline =
      config.kind === "existing" && recentlyLost ? Date.now() + this.limits.reattachWaitMs : 0;
    for (;;) {
      try {
        return await start();
      } catch (error) {
        if (!(error instanceof ServerBrowserUnavailableError) || Date.now() >= deadline)
          throw error;
        await new Promise((resolve) => setTimeout(resolve, REATTACH_POLL_MS));
      }
    }
  }

  /** The isolation of the browser that runs now, or of the one the next start brings. */
  private isolationOfRunningEngine(): "context" | "shared" {
    const kind = this.launchedChromium?.isAlive ? this.runningEngine : this.engineConfig().kind;
    return SERVER_BROWSER_ENGINE_TRAITS[kind ?? "headless"].isolation;
  }

  private async closeChromium(): Promise<void> {
    this.cancelBrowserIdle();
    const pending = this.chromium;
    this.chromium = null;
    const chromium = await pending?.catch(() => null);
    if (chromium && this.runningEngine === "managed-chrome")
      await this.saveSessionCookies(chromium);
    await chromium?.close();
  }

  /**
   * Managed Chrome keeps its own profile, but a session cookie (no expiry) ends with the browser
   * session, as in any Chrome. A person's Chrome runs for days; Paseo's exits when idle, which
   * would sign dev apps with session-cookie logins out every few minutes. Session cookies are
   * carried across Paseo's own restarts of it; everything else stays Chrome's.
   */
  private async saveSessionCookies(chromium: SharedChromium): Promise<void> {
    if (!chromium.isAlive) return;
    try {
      const cookies = await chromium.getCookies(null, { sessionOnly: true });
      const state: WorkspaceStorageState = { version: 1, cookies, origins: {} };
      const key = sessionCookiesKey(this.runningEngineConfig);
      await this.managedChromeStore.save(key, JSON.stringify(state));
    } catch (error) {
      this.options.logger.warn({ err: error }, "Server browser: session cookies not saved");
    }
  }

  private async restoreSessionCookies(
    chromium: SharedChromium,
    config: ServerBrowserEngineConfig,
  ): Promise<void> {
    const state = await this.managedChromeStore.load(sessionCookiesKey(config));
    if (!state) return;
    await chromium.setCookies(null, state.cookies).catch((error) => {
      this.options.logger.warn({ err: error }, "Server browser: session cookies not restored");
    });
  }

  private routeEvent(event: CdpEvent): void {
    for (const tab of this.tabs.values()) {
      if (tab.owns(event.sessionId)) {
        tab.handleEvent(event);
        return;
      }
    }
  }

  private findTabByTarget(targetId: string): ServerBrowserTab | undefined {
    for (const tab of this.tabs.values()) if (tab.cdpTargetId === targetId) return tab;
    return undefined;
  }

  private async onTabNavigated(workspaceId: string, url: string): Promise<void> {
    const origin = originOf(url);
    const context = origin ? await this.contexts.get(workspaceId)?.catch(() => null) : null;
    if (!origin || !context) return;
    context.touchedOrigins.add(origin);
    this.scheduleSave(context);
  }

  private onTargetDestroyed(targetId: string): void {
    const tab = this.findTabByTarget(targetId);
    // Clearing data disposes the context; the tabs come back under the same ids.
    if (!tab || tab.isSuspended || this.clearing.has(tab.workspaceId)) return;
    this.tabs.delete(tab.browserId);
    tab.dispose();
    void removeUploads(this.uploadsDir(), tab.browserId).catch(() => {});
    this.afterTabRemoved(tab.workspaceId);
  }

  private onChromiumExit(chromium: SharedChromium | null): void {
    if (chromium && this.launchedChromium === chromium) this.launchedChromium = null;
    if (this.shuttingDown) return;
    // Every context died with the process; their storage is what the last save wrote. A pending
    // save timer finds its browser gone and writes nothing.
    this.contexts.clear();
    this.browserLostAt = Date.now();
    // A suspended tab has no page in the browser; it stays and reloads in the next one.
    const tabs = this.liveTabs().filter((tab) => !this.clearing.has(tab.workspaceId));
    for (const tab of tabs) {
      this.tabs.delete(tab.browserId);
      tab.dispose();
      this.lostTabs.add(tab.browserId);
    }
    for (const browserId of this.lostTabs) {
      if (this.lostTabs.size <= MAX_LOST_TABS) break;
      this.lostTabs.delete(browserId);
    }
    for (const timer of this.contextIdleTimers.values()) clearTimeout(timer);
    this.contextIdleTimers.clear();
    if (tabs.length > 0) {
      this.options.logger.warn({ tabs: tabs.length }, "Server browser exited with open tabs");
      this.scheduleNotify();
    }
  }

  /** A tab closed or suspended: a workspace with no live tab left lets its context go idle. */
  private afterTabRemoved(workspaceId: string): void {
    this.scheduleNotify();
    const remaining = this.liveTabs().some((tab) => tab.workspaceId === workspaceId);
    if (!remaining && this.contexts.has(workspaceId)) this.scheduleContextIdle(workspaceId);
  }

  private scheduleContextIdle(workspaceId: string): void {
    this.cancelContextIdle(workspaceId);
    const timer = setTimeout(() => {
      this.contextIdleTimers.delete(workspaceId);
      if (this.liveTabs().some((tab) => tab.workspaceId === workspaceId)) return;
      void this.closeContext(workspaceId, { save: true });
    }, this.limits.contextIdleMs);
    timer.unref?.();
    this.contextIdleTimers.set(workspaceId, timer);
  }

  private cancelContextIdle(workspaceId: string): void {
    const timer = this.contextIdleTimers.get(workspaceId);
    if (timer) clearTimeout(timer);
    this.contextIdleTimers.delete(workspaceId);
  }

  private scheduleBrowserIdle(): void {
    this.cancelBrowserIdle();
    this.browserIdleTimer = setTimeout(() => {
      this.browserIdleTimer = null;
      if (this.contexts.size > 0 || this.closingContexts.size > 0) return;
      void this.closeChromium();
    }, this.limits.browserIdleMs);
    this.browserIdleTimer.unref?.();
  }

  private cancelBrowserIdle(): void {
    if (this.browserIdleTimer) clearTimeout(this.browserIdleTimer);
    this.browserIdleTimer = null;
  }

  private ensureSweeps(): void {
    if (!this.tabSweep) {
      this.tabSweep = setInterval(
        () => void this.sweepIdleTabs(),
        Math.min(60_000, this.limits.tabIdleMs),
      );
      this.tabSweep.unref?.();
    }
    if (!this.saveSweep) {
      this.saveSweep = setInterval(() => this.saveWorkspacesWithTabs(), this.limits.saveIntervalMs);
      this.saveSweep.unref?.();
    }
  }

  private stopSweeps(): void {
    if (this.tabSweep) clearInterval(this.tabSweep);
    if (this.saveSweep) clearInterval(this.saveSweep);
    this.tabSweep = null;
    this.saveSweep = null;
  }

  /** Idle live tabs are suspended; suspended tabs past their time close. Resolves when done. */
  public async sweepIdleTabs(): Promise<void> {
    const now = this.now();
    const work: Promise<void>[] = [];
    for (const tab of this.tabs.values()) {
      if (tab.isSuspended) {
        if (!tab.pinned && tab.lastUsedAt < now - this.limits.suspendedTabTtlMs)
          work.push(this.closeTab(tab.browserId));
      } else if (tab.viewerCount > 0) tab.touch();
      else if (tab.lastUsedAt < now - this.limits.tabIdleMs)
        work.push(this.suspendTab(tab.browserId));
    }
    await Promise.all(work.map((item) => item.catch(() => {})));
  }

  private saveWorkspacesWithTabs(): void {
    const workspaces = new Set(this.liveTabs().map((tab) => tab.workspaceId));
    for (const workspaceId of workspaces) void this.saveWorkspaceStorage(workspaceId);
    const chromium = this.launchedChromium;
    if (chromium && this.runningEngine === "managed-chrome" && this.liveTabs().length > 0) {
      void this.saveSessionCookies(chromium);
    }
  }

  private scheduleNotify(): void {
    if (this.notifyScheduled) return;
    this.notifyScheduled = true;
    setTimeout(() => {
      this.notifyScheduled = false;
      const tabs = this.listTabs();
      const status = this.status();
      for (const listener of this.listeners) listener(tabs, status);
    }, 50);
  }

  /** Null on engines without tab capture: Headless (light) and Existing browser. */
  private async videoCapture(): Promise<TabVideoCapture | null> {
    // A viewer of a suspended tab may come after the browser exited; its wake starts it anyway.
    if (!this.launchedChromium?.isAlive && this.isEnabled()) {
      if (this.engineConfig().kind !== "managed-chrome") return null;
      await this.ensureChromium().catch(() => null);
    }
    const chromium = this.launchedChromium;
    if (!chromium?.isAlive || this.runningEngine !== "managed-chrome") return null;
    if (this.tabVideo?.chromium !== chromium) {
      const capture = TabVideoCapture.load(
        chromium.cdp,
        join(this.rootDir(), "tab-video-extension"),
      );
      capture.catch((error: unknown) =>
        this.options.logger.warn({ err: error }, "Server browser tab video unavailable"),
      );
      this.tabVideo = { chromium, capture };
    }
    return this.tabVideo.capture;
  }

  private rootDir(): string {
    return join(this.options.paseoHome, "server-browser");
  }

  private createRegistry(): BrowserRegistry {
    const live = () => [...this.tabs.values()].filter((tab) => !tab.isClosed);
    return {
      listRegisteredBrowserIdsForWorkspace: ({ workspaceId, serverId }) =>
        serverId !== this.serverId
          ? []
          : live()
              .filter((tab) => tab.workspaceId === workspaceId)
              .map((tab) => tab.browserId),
      getTabContents: (browserId): TabContents | null => this.tabs.get(browserId)?.contents ?? null,
      getBrowserScope: (browserId) => {
        const tab = this.tabs.get(browserId);
        return tab ? { serverId: this.serverId, workspaceId: tab.workspaceId } : null;
      },
      getWorkspaceActiveBrowserId: ({ workspaceId, serverId }) => {
        if (serverId !== this.serverId) return null;
        const tabs = live().filter((tab) => tab.workspaceId === workspaceId);
        tabs.sort((a, b) => b.lastUsedAt - a.lastUsedAt);
        return tabs[0]?.browserId ?? null;
      },
    };
  }
}

interface OpenTabParams {
  workspaceId: string;
  url: string;
  openedBy: "agent" | "user";
  browserId?: string;
  viewport?: ServerBrowserViewport;
}

function roomNotice(maxTabs: number, suspended: ServerBrowserTab[]): string {
  const names = suspended.map((tab) => `browserId=${tab.browserId} (${tab.currentUrl})`).join(", ");
  return `Note: the server browser already had ${maxTabs} open tabs, its limit, so it suspended the one used longest ago that nobody was watching: ${names}. It stays in browser_list_tabs and reloads its page when used.`;
}

function setOrigin(context: WorkspaceContext, origin: string, items: LocalStorageItems): void {
  if (items.length > 0) context.origins.set(origin, items);
  else context.origins.delete(origin);
}

function serializeState(context: WorkspaceContext, cookies: ChromiumCookie[]): string {
  const state: WorkspaceStorageState = {
    version: 1,
    cookies,
    origins: Object.fromEntries(context.origins),
  };
  return JSON.stringify(state);
}

async function withTimeout(work: Promise<unknown>, ms: number): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([
    work.catch(() => {}),
    new Promise<void>((resolve) => {
      timer = setTimeout(resolve, ms);
    }),
  ]);
  clearTimeout(timer);
}

export function assertNavigableUrl(url: string): void {
  if (url === "about:blank") return;
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new Error(`Not a valid URL: ${url}`);
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("The server browser only opens http and https URLs.");
  }
}

/**
 * A command's error as the agent sees it. A browser that is not there (closed, not running,
 * nothing at the Existing browser's address) is retryable under the code the broker uses for an
 * unreachable browser host: the next tab starts or reattaches it.
 */
function commandFailure(requestId: string, error: unknown): BrowserToolsResponsePayload {
  const message = error instanceof Error ? error.message : String(error);
  if (error instanceof ServerBrowserLimitError) {
    return browserToolsFailure({ requestId, code: "browser_denied", message });
  }
  if (error instanceof ServerBrowserUnavailableError) {
    return browserToolsFailure({ requestId, code: "browser_no_host", message, retryable: true });
  }
  return browserToolsFailure({ requestId, code: "browser_unknown_error", message });
}

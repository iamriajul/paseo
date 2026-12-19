import { contextBridge, ipcRenderer, webUtils } from "electron";
import type { BrowserKeyboardPolicy } from "./features/browser-keyboard/index.js";
import type { HostTransportSpec } from "@getpaseo/protocol/host-target";
import type { PaseoInternalLinkTarget } from "@getpaseo/protocol/internal-link";
import type { BrowserProxyStatusSnapshot } from "./features/browser-proxy/index.js";
import type { DesktopWindowChromeMode } from "./window/chrome.js";

// This preload runs in Electron's sandbox and is tsc-compiled (not bundled), so it MUST
// NOT emit any runtime module load other than "electron" — a require() of a local or
// third-party module throws and aborts the preload before exposeInMainWorld runs, leaving
// window.paseoDesktop undefined (the 0.1.108 regression, #2103). Keep this literal in sync
// with PASEO_BROWSER_PROFILE_PARTITION in features/browser-profile.ts; preload-sandbox.test.ts
// guards both the no-local-import rule and this drift. Type-only imports are fine (erased at emit).
const PASEO_BROWSER_PROFILE_PARTITION = "persist:paseo-browser";

type EventHandler = (payload: unknown) => void;

function readArgValue(prefix: string): string | undefined {
  return process.argv.find((argument) => argument.startsWith(prefix))?.slice(prefix.length);
}

function readWindowChromeMode(): DesktopWindowChromeMode {
  const prefix = "--paseo-window-chrome-mode=";
  const value = process.argv.find((argument) => argument.startsWith(prefix))?.slice(prefix.length);
  if (value === "native-mac" || value === "custom-windows" || value === "custom-linux") {
    return value;
  }
  // COMPAT(windowChromeMode): added in v0.5.3; remove after 2026-11-25.
  if (process.platform === "darwin") return "native-mac";
  return process.platform === "linux" ? "custom-linux" : "custom-windows";
}

// OS window focus, cached here because the renderer reads it synchronously. document.hasFocus()
// is false while an embedded <webview>/<iframe> (Code Server, Browser) holds focus even though the
// Paseo BrowserWindow is focused. One cache for the window: getCurrentWindow() is called on every
// visibility check, and a cache created per call read its `true` seed before main ever answered, so
// a blurred window always counted as focused and attention never brought Paseo forward.
let osWindowFocused = true;
ipcRenderer.on("paseo:window:focus-state", (_ipcEvent, payload: { focused?: unknown }) => {
  if (payload && typeof payload.focused === "boolean") {
    osWindowFocused = payload.focused;
  }
});
void ipcRenderer
  .invoke("paseo:window:isFocused")
  .then((focused: unknown) => {
    if (typeof focused === "boolean") {
      osWindowFocused = focused;
    }
    return undefined;
  })
  .catch(() => undefined);

interface AttachedBrowserRegistration {
  partition: string;
  browserId: string;
  serverId: string;
  workspaceId: string;
  webContentsId: number;
}

contextBridge.exposeInMainWorld("paseoDesktop", {
  platform: process.platform,
  deviceName: readArgValue("--paseo-device-name="),
  osVersion: readArgValue("--paseo-os-version="),
  windowChromeMode: readWindowChromeMode(),
  browserHostLabel: readArgValue("--paseo-browser-host-label="),
  browserHostInstanceId: readArgValue("--paseo-browser-host-instance-id="),
  invoke: (command: string, args?: Record<string, unknown>) =>
    ipcRenderer.invoke("paseo:invoke", command, args),
  getPendingOpenProject: () =>
    ipcRenderer.invoke("paseo:get-pending-open-project") as Promise<string | null>,
  agentNavigation: {
    ready: () =>
      ipcRenderer.invoke("paseo:agent-navigation:ready") as Promise<PaseoInternalLinkTarget | null>,
  },
  events: {
    on: (event: string, handler: EventHandler): Promise<() => void> => {
      const listener = (_ipcEvent: Electron.IpcRendererEvent, payload: unknown) => {
        handler(payload);
      };
      ipcRenderer.on(`paseo:event:${event}`, listener);
      return Promise.resolve(() => {
        ipcRenderer.removeListener(`paseo:event:${event}`, listener);
      });
    },
  },
  window: {
    openNew: (options?: { pendingOpenProjectPath?: string | null }) =>
      ipcRenderer.invoke("paseo:window:openNew", options),
    getCurrentWindow: () => {
      return {
        minimize: () => ipcRenderer.invoke("paseo:window:minimize"),
        close: () => ipcRenderer.invoke("paseo:window:close"),
        toggleMaximize: () => ipcRenderer.invoke("paseo:window:toggleMaximize"),
        isMaximized: () => ipcRenderer.invoke("paseo:window:isMaximized"),
        setFullscreen: (fullscreen: boolean) =>
          ipcRenderer.invoke("paseo:window:setFullscreen", fullscreen),
        isFullscreen: () => ipcRenderer.invoke("paseo:window:isFullscreen"),
        updateChrome: (update: { backgroundColor?: string; trafficLightOffsetY?: number }) =>
          ipcRenderer.invoke("paseo:window:updateChrome", update),
        onResized: (handler: EventHandler): (() => void) => {
          const listener = (_ipcEvent: Electron.IpcRendererEvent, payload: unknown) => {
            handler(payload);
          };
          ipcRenderer.on("paseo:window:resized", listener);
          return () => {
            ipcRenderer.removeListener("paseo:window:resized", listener);
          };
        },
        setBadgeCount: (count?: number) => ipcRenderer.invoke("paseo:window:setBadgeCount", count),
        focus: () => ipcRenderer.invoke("paseo:window:focus") as Promise<boolean>,
        /** Sync: OS BrowserWindow focused (true while Code Server webview has focus). */
        isFocused: () => osWindowFocused,
      };
    },
  },
  dialog: {
    ask: (message: string, options?: Record<string, unknown>) =>
      ipcRenderer.invoke("paseo:dialog:ask", message, options),
    askWithCheckbox: (message: string, options: Record<string, unknown>) =>
      ipcRenderer.invoke("paseo:dialog:askWithCheckbox", message, options),
    open: (options?: Record<string, unknown>) => ipcRenderer.invoke("paseo:dialog:open", options),
  },
  notification: {
    isSupported: () => ipcRenderer.invoke("paseo:notification:isSupported"),
    sendNotification: (payload: {
      title: string;
      body?: string;
      data?: Record<string, unknown>;
      silent?: boolean;
    }) => ipcRenderer.invoke("paseo:notification:send", payload),
  },
  opener: {
    openUrl: (url: string) => ipcRenderer.invoke("paseo:opener:openUrl", url),
    listAllowedProtocols: () =>
      ipcRenderer.invoke("paseo:opener:listAllowedProtocols") as Promise<string[]>,
    resetAllowedProtocols: () =>
      ipcRenderer.invoke("paseo:opener:resetAllowedProtocols") as Promise<void>,
  },
  editor: {
    listTargets: (input?: { workspacePath?: string }) =>
      ipcRenderer.invoke("paseo:editor:listTargets", input),
    openTarget: (input: {
      editorId: string;
      workspacePath: string;
      filePath?: string;
      line?: number;
      column?: number;
    }) => ipcRenderer.invoke("paseo:editor:openTarget", input),
    openDefaultApp: (input: { path: string }) =>
      ipcRenderer.invoke("paseo:editor:openDefaultApp", input),
  },
  webUtils: {
    getPathForFile: (file: File) => webUtils.getPathForFile(file),
  },
  menu: {
    showContextMenu: (input?: Record<string, unknown>) =>
      ipcRenderer.invoke("paseo:menu:showContextMenu", input),
    setCapturingShortcut: (capturing: boolean) =>
      ipcRenderer.invoke("paseo:menu:set-capturing-shortcut", capturing),
  },
  browser: {
    setShortcutPolicy: (input: BrowserKeyboardPolicy) =>
      ipcRenderer.invoke("paseo:browser:set-shortcut-policy", input),
    profilePartition: PASEO_BROWSER_PROFILE_PARTITION,
    listProfiles: () => ipcRenderer.invoke("paseo:browser:list-profiles"),
    createProfile: (input: unknown) => ipcRenderer.invoke("paseo:browser:create-profile", input),
    renameProfile: (input: unknown) => ipcRenderer.invoke("paseo:browser:rename-profile", input),
    removeProfile: (input: unknown) => ipcRenderer.invoke("paseo:browser:remove-profile", input),
    registerAttachedBrowser: (input: AttachedBrowserRegistration) =>
      ipcRenderer.invoke("paseo:browser:register-attached", input),
    registerWorkspaceBrowser: (input: {
      browserId: string;
      serverId: string;
      workspaceId: string;
      directLoopback?: boolean;
    }) => ipcRenderer.invoke("paseo:browser:register-workspace-browser", input),
    unregisterWorkspaceBrowser: (browserId: string) =>
      ipcRenderer.invoke("paseo:browser:unregister-workspace-browser", browserId),
    setWorkspaceActiveBrowser: (input: {
      serverId: string;
      workspaceId: string;
      browserId: string | null;
    }) => ipcRenderer.invoke("paseo:browser:set-workspace-active-browser", input),
    focus: (browserId: string) => ipcRenderer.invoke("paseo:browser:focus", browserId),
    openDevTools: (browserId: string) =>
      ipcRenderer.invoke("paseo:browser:open-devtools", browserId),
    clearProfile: (input?: {
      slug?: string;
      legacyBrowserIds?: string[];
      hostServerIds?: string[];
    }) => ipcRenderer.invoke("paseo:browser:clear-profile", input),
    ensureHostProxy: (input: {
      serverId: string;
      target: HostTransportSpec;
      profileSlug?: string;
      workspaceId?: string;
      forceReconnect?: boolean;
    }) =>
      ipcRenderer.invoke(
        "paseo:browser-proxy:ensure-host",
        input,
      ) as Promise<BrowserProxyStatusSnapshot>,
    updateHostProxyTarget: (input: { serverId: string; target: HostTransportSpec }) =>
      ipcRenderer.invoke("paseo:browser-proxy:update-target", input),
    getHostProxyStatus: (serverId: string) =>
      ipcRenderer.invoke(
        "paseo:browser-proxy:get-status",
        serverId,
      ) as Promise<BrowserProxyStatusSnapshot | null>,
    releaseHostProxy: (serverId: string) =>
      ipcRenderer.invoke("paseo:browser-proxy:release-host", serverId),
    deliverProxyTicket: (input: { requestId: string; ticket?: string; error?: string }) =>
      ipcRenderer.invoke("paseo:browser-proxy:deliver-ticket", input),
    executeAutomationCommand: (
      request: Record<string, unknown>,
      context: { serverId: string; uploadRoot: string | null },
    ) => ipcRenderer.invoke("paseo:browser:execute-automation-command", request, context),
    acknowledgeFocusGuard: (input: { token: string; composing: boolean }) =>
      ipcRenderer.send("paseo:browser:focus-guard-ready", input),
    captureElement: (
      browserId: string,
      rect: { x: number; y: number; width: number; height: number },
    ) => ipcRenderer.invoke("paseo:browser:capture-element", browserId, rect),
    copyElement: (payload: { text?: string; imageDataUrl?: string }) =>
      ipcRenderer.invoke("paseo:browser:copy-element", payload),
    sendLoopbackTunnelOpenResult: (payload: {
      tunnelId: string;
      ok: boolean;
      reason?: string | null;
    }) => ipcRenderer.send("paseo:browser:loopback-tunnel-open-result", payload),
    sendLoopbackTunnelData: (payload: { tunnelId: string; binaryBase64: string }) =>
      ipcRenderer.send("paseo:browser:loopback-tunnel-data", payload),
    sendLoopbackTunnelClose: (payload: { tunnelId: string; reason?: string | null }) =>
      ipcRenderer.send("paseo:browser:loopback-tunnel-close", payload),
    startPortForward: (input: {
      browserId: string;
      ports: number[];
      fallbackToAnyPort?: boolean;
      host?: { serverId: string; workspaceId: string };
    }) => ipcRenderer.invoke("paseo:browser:port-forward:start", input),
    stopPortForward: (input: { browserId: string; remotePort: number }) =>
      ipcRenderer.invoke("paseo:browser:port-forward:stop", input),
    stopAllPortForwards: (browserId: string) =>
      ipcRenderer.invoke("paseo:browser:port-forward:stop-all", browserId),
    setServerTabFocus: (input: { token: string; focused: boolean }) =>
      ipcRenderer.send("paseo:browser:server-tab-focus", input),
    listPortForwards: (browserId: string) =>
      ipcRenderer.invoke("paseo:browser:port-forward:list", browserId),
  },
});

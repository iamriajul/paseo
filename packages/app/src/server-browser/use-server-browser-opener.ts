import { useCallback } from "react";
import { getIsElectron } from "@/constants/platform";
import { useDaemonConfig } from "@/hooks/use-daemon-config";
import { useHostRuntimeClient } from "@/runtime/host-runtime";
import type { WorkspaceTabTarget } from "@/workspace-tabs/model";
import { resolveNewTabTarget, type NewTabTarget } from "./engine-mode";
import { openHostTab } from "./host-tabs";
import { isServerBrowserEnabled } from "./store";

export function shouldOpenInServerBrowser(params: {
  serverBrowserEnabled: boolean;
  target: NewTabTarget;
  isDesktopApp: boolean;
}): boolean {
  if (!params.serverBrowserEnabled) return false;
  if (params.target === "server") return true;
  return !params.isDesktopApp;
}

/**
 * Routes pressed workspace URLs (chat links, scripts menu, ports panel, previews) according to the
 * host's `serverBrowser.newTabTarget` setting while the server browser is on: Automatic and Desktop
 * use the desktop app's own Browser when running in the desktop app and the server browser on web
 * or phone; Server always uses the server browser. Returns false when the server browser is off or
 * the desktop app should open its own Browser.
 */
export function useServerBrowserUrlOpener(params: {
  serverId: string;
  workspaceId: string;
  openFocused: (target: WorkspaceTabTarget) => void;
  onError?: (message: string) => void;
}): (url: string) => boolean {
  const { serverId, workspaceId, openFocused, onError } = params;
  const client = useHostRuntimeClient(serverId);
  const { config } = useDaemonConfig(serverId);
  const newTabTarget = resolveNewTabTarget(config?.serverBrowser);
  return useCallback(
    (url: string) => {
      if (!client || !workspaceId) return false;
      if (
        !shouldOpenInServerBrowser({
          serverBrowserEnabled: isServerBrowserEnabled(serverId),
          target: newTabTarget,
          isDesktopApp: getIsElectron(),
        })
      ) {
        return false;
      }
      if (!/^https?:\/\//i.test(url)) return false;
      openHostTab({ client, serverId, workspaceId, url, place: openFocused }).catch(
        (error: unknown) => onError?.(error instanceof Error ? error.message : String(error)),
      );
      return true;
    },
    [client, newTabTarget, onError, openFocused, serverId, workspaceId],
  );
}

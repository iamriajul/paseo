import { useCallback, useEffect, useMemo } from "react";
import { AppState } from "react-native";
import { useTranslation } from "react-i18next";
import { showActionToast } from "@/components/ui/show-action-toast";
import { useOptionalToast } from "@/contexts/toast-context";
import { useHostFeature } from "@/runtime/host-features";
import { getHostRuntimeStore, useHostRuntimeConnectionStatus } from "@/runtime/host-runtime";
import { getWorkspaceAttachmentsSync } from "./composer-host-sync";
import type { HostDraftSync } from "./host-draft-sync";

/** Connects syncs to their host while it is online, and has them catch up when the app returns. */
export function useHostDraftConnector(
  serverId: string | null,
): ((sync: HostDraftSync) => { ready: Promise<void>; disconnect: () => void }) | null {
  const { t } = useTranslation();
  const toast = useOptionalToast();
  const isSupported = useHostFeature(serverId, "uiState");
  const isOnline = useHostRuntimeConnectionStatus(serverId ?? "") === "online";

  const offerRestore = useCallback(
    (restore: () => void) => {
      if (!toast) return;
      showActionToast(toast, {
        message: t("composer.draftSync.changedElsewhere"),
        actionLabel: t("composer.draftSync.useOther"),
        testID: "composer-draft-superseded",
        onAction: restore,
      });
    },
    [t, toast],
  );

  return useMemo(() => {
    if (!isSupported || !isOnline || !serverId) return null;
    return (sync) => {
      const client = getHostRuntimeStore().getClient(serverId);
      if (!client) return { ready: Promise.resolve(), disconnect: () => undefined };
      const connection = sync.connect({ client, onSuperseded: offerRestore });
      const appState = AppState.addEventListener("change", (state) => {
        if (state === "active") void sync.refresh();
      });
      return {
        ready: connection.ready,
        disconnect: () => {
          appState.remove();
          connection.disconnect();
        },
      };
    };
  }, [isOnline, isSupported, offerRestore, serverId]);
}

/** Keeps the elements and pull request context of these scopes the same on every device. */
export function useWorkspaceAttachmentsHostSync(
  serverId: string,
  scopeKeys: readonly string[],
): void {
  const connect = useHostDraftConnector(serverId);
  useEffect(() => {
    if (!connect) return;
    const connections = scopeKeys.flatMap((scopeKey) => {
      const sync = getWorkspaceAttachmentsSync(serverId, scopeKey);
      return sync ? [connect(sync)] : [];
    });
    return () => {
      for (const connection of connections) connection.disconnect();
    };
  }, [connect, scopeKeys, serverId]);
}

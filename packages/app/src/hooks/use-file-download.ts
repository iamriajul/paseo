import { useCallback, useMemo } from "react";
import { getHostRuntimeStore, useHosts } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import { useDownloadStore } from "@/stores/download-store";
import { useFileExplorerActions } from "@/hooks/use-file-explorer-actions";

interface UseFileDownloadParams {
  serverId: string;
  workspaceId?: string | null;
  workspaceRoot: string;
}

/**
 * Returns a stable callback that downloads a single file by its workspace-relative path. Pass
 * `cwd` for a file outside the workspace. Shared by the file explorer tree and the git diff
 * pane so both surfaces download through the same download-store pipeline instead
 * of duplicating the plumbing: the HTTP token download over a direct TCP connection,
 * the session socket over anything else.
 */
export function useFileDownload({
  serverId,
  workspaceId,
  workspaceRoot,
}: UseFileDownloadParams): (input: { fileName: string; path: string; cwd?: string }) => void {
  const daemons = useHosts();
  const daemonProfile = useMemo(
    () => daemons.find((daemon) => daemon.serverId === serverId),
    [daemons, serverId],
  );
  const normalizedWorkspaceRoot = useMemo(() => workspaceRoot.trim(), [workspaceRoot]);
  const workspaceScopeId = useMemo(
    () => workspaceId?.trim() || normalizedWorkspaceRoot,
    [normalizedWorkspaceRoot, workspaceId],
  );
  const { requestFileDownloadToken, requestFileBytes } = useFileExplorerActions({
    serverId,
    workspaceId,
    workspaceRoot: normalizedWorkspaceRoot,
  });
  const startDownload = useDownloadStore((state) => state.startDownload);
  // COMPAT(downloadStream): added in v0.15.911, drop gate after 2027-05-11.
  const streams = useSessionStore(
    (state) => state.sessions[serverId]?.serverInfo?.features?.downloadStream === true,
  );
  const client = useSessionStore((state) => state.sessions[serverId]?.client ?? null);

  return useCallback(
    ({ fileName, path, cwd }) => {
      if (!workspaceScopeId) {
        return;
      }
      void startDownload({
        serverId,
        scopeId: workspaceScopeId,
        fileName,
        path,
        daemonProfile,
        activeConnectionId: getHostRuntimeStore().getSnapshot(serverId)?.activeConnectionId ?? null,
        requestFileDownloadToken: (targetPath) => requestFileDownloadToken(targetPath, cwd),
        openStream:
          streams && client
            ? (signal) =>
                client.openDownloadStream(
                  { cwd: cwd ?? normalizedWorkspaceRoot, path, kind: "file" },
                  { signal },
                )
            : null,
        readFile: (targetPath, maxBytes) => requestFileBytes(targetPath, maxBytes, cwd),
      });
    },
    [
      client,
      normalizedWorkspaceRoot,
      streams,
      daemonProfile,
      requestFileBytes,
      requestFileDownloadToken,
      serverId,
      startDownload,
      workspaceScopeId,
    ],
  );
}

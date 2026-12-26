import { memo, useCallback, useState, type ReactElement } from "react";
import { Text, View } from "react-native";
import { useTranslation } from "react-i18next";
import CircleStop from "lucide-react-native/icons/circle-stop";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import type { PromptCacheMissBlock } from "@getpaseo/protocol/agent-cache-warm";
import { Button } from "@/components/ui/button";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useHostRuntimeClient, useHostRuntimeIsConnected } from "@/runtime/host-runtime";
import { useSessionStore } from "@/stores/session-store";
import type { Theme } from "@/styles/theme";
import { toErrorMessage } from "@/utils/error-messages";

const ThemedCircleStop = withUnistyles(CircleStop);
const dangerIconColorMapping = (theme: Theme) => ({ color: theme.colors.statusDanger });

/** The host's cache miss limit stopped this agent, until the user clears its misses. */
export function useCacheMissBlock(serverId: string, agentId: string): PromptCacheMissBlock | null {
  return useSessionStore((state) => {
    const session = state.sessions[serverId];
    const agent = session?.agents?.get(agentId) ?? session?.agentDetails?.get(agentId);
    return agent?.promptCache?.missBlock ?? null;
  });
}

/**
 * Says why nothing reaches the agent and offers the one way out. Clearing is the same action as
 * the cache pill's "Clear count".
 */
export const CacheMissLimitBanner = memo(function CacheMissLimitBanner({
  serverId,
  agentId,
  block,
  readOnly,
  onToastError,
}: {
  serverId: string;
  agentId: string;
  block: PromptCacheMissBlock;
  readOnly?: boolean;
  onToastError?: (message: string) => void;
}): ReactElement {
  const { t } = useTranslation();
  const isCompact = useIsCompactFormFactor();
  const client = useHostRuntimeClient(serverId);
  const isConnected = useHostRuntimeIsConnected(serverId);
  const [isClearing, setIsClearing] = useState(false);

  const clear = useCallback(async () => {
    if (!client || isClearing) return;
    setIsClearing(true);
    try {
      const payload = await client.clearPromptCacheMisses({ agentIds: [agentId] });
      if (payload.error) throw new Error(payload.error);
    } catch (error) {
      onToastError?.(toErrorMessage(error));
    } finally {
      setIsClearing(false);
    }
  }, [client, isClearing, agentId, onToastError]);

  return (
    <View
      style={[styles.container, isCompact && styles.containerCompact]}
      accessibilityRole="alert"
      testID="cache-miss-limit-banner"
    >
      <View style={[styles.iconContainer, isCompact && styles.iconContainerCompact]}>
        <ThemedCircleStop size={20} uniProps={dangerIconColorMapping} />
      </View>
      <View style={styles.content}>
        <Text style={styles.title}>
          {t("promptCache.missLimit.title", { count: block.misses })}
        </Text>
        <Text style={styles.message}>
          {t(
            block.compacted ? "promptCache.missLimit.compacted" : "promptCache.missLimit.message",
            {
              limit: block.limit,
            },
          )}
        </Text>
      </View>
      {readOnly ? null : (
        <View style={isCompact ? styles.actionsCompact : styles.actions}>
          <Button
            variant="secondary"
            testID="cache-miss-limit-clear"
            onPress={clear}
            loading={isClearing}
            disabled={!client || !isConnected}
          >
            {t("promptCache.missLimit.clear")}
          </Button>
        </View>
      )}
    </View>
  );
});

const styles = StyleSheet.create((theme: Theme) => ({
  container: {
    backgroundColor: theme.colors.surface1,
    borderWidth: theme.borderWidth[1],
    borderColor: theme.colors.statusDanger,
    borderRadius: theme.borderRadius.xl,
    paddingVertical: theme.spacing[3],
    paddingHorizontal: theme.spacing[4],
    marginVertical: theme.spacing[2],
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
  },
  containerCompact: { flexDirection: "column", alignItems: "stretch" },
  iconContainer: { flexShrink: 0 },
  iconContainerCompact: { alignSelf: "flex-start" },
  content: { flex: 1, gap: theme.spacing[1] },
  title: {
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
    color: theme.colors.foreground,
  },
  message: { fontSize: theme.fontSize.sm, color: theme.colors.foregroundMuted },
  actions: { flexShrink: 0 },
  actionsCompact: { alignItems: "flex-end" },
}));

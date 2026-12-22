import { useCallback, useMemo, useState, type ReactNode } from "react";
import { Text } from "react-native";
import { useTranslation } from "react-i18next";
import ArrowUpRight from "lucide-react-native/icons/arrow-up-right";
import { StyleSheet, withUnistyles } from "react-native-unistyles";
import type { McpToolIdentity, ToolCallDetail } from "@getpaseo/protocol/agent-types";
import { getToolCallAgentRef } from "@getpaseo/protocol/paseo-tool-presentation/index";
import { PressHighlight } from "@/components/ui/press-highlight";
import { useIsCompactFormFactor } from "@/constants/layout";
import { useSessionStore } from "@/stores/session-store";
import { ICON_SIZE, type Theme } from "@/styles/theme";
import { navigateToAgent } from "@/utils/navigate-to-agent";

const ThemedArrow = withUnistyles(ArrowUpRight);
const mutedMapping = (theme: Theme) => ({ color: theme.colors.foregroundMuted });
const foregroundMapping = (theme: Theme) => ({ color: theme.colors.foreground });

/**
 * The trailing control of a row about another agent: a message sent to one, a notification from
 * one, an agent just created. Undefined when the row names no agent, or one on a host this app is
 * not connected to.
 */
export function useOpenAgentTrailing(input: {
  serverId: string | undefined;
  toolName: string;
  mcp?: McpToolIdentity;
  detail: ToolCallDetail | undefined;
  metadata?: Record<string, unknown>;
}): (() => ReactNode) | undefined {
  const { toolName, mcp, detail, metadata } = input;
  const ref = useMemo(
    () => getToolCallAgentRef({ toolName, mcp, detail, metadata }),
    [detail, mcp, metadata, toolName],
  );
  const host = ref?.serverId ?? input.serverId;
  const agentId = ref?.agentId;
  const reachable = useSessionStore((state) => Boolean(agentId && host && state.sessions[host]));
  return useMemo(() => {
    if (!reachable || !agentId || !host) return undefined;
    return () => <OpenAgentButton serverId={host} agentId={agentId} />;
  }, [agentId, host, reachable]);
}

function OpenAgentButton({ serverId, agentId }: { serverId: string; agentId: string }) {
  const { t } = useTranslation();
  const isCompact = useIsCompactFormFactor();
  const [hovered, setHovered] = useState(false);
  const hoverIn = useCallback(() => setHovered(true), []);
  const hoverOut = useCallback(() => setHovered(false), []);
  const open = useCallback(() => {
    navigateToAgent({ serverId, agentId });
  }, [agentId, serverId]);
  return (
    <PressHighlight
      onPress={open}
      onHoverIn={hoverIn}
      onHoverOut={hoverOut}
      accessibilityRole="button"
      accessibilityLabel={t("message.actions.openAgent")}
      hitSlop={8}
      style={styles.button}
      highlightStyle={styles.buttonHovered}
      testID="tool-call-open-agent"
    >
      {isCompact ? null : (
        <Text style={[styles.label, hovered && styles.labelHovered]}>
          {t("message.actions.openAgent")}
        </Text>
      )}
      <ThemedArrow size={ICON_SIZE.sm} uniProps={hovered ? foregroundMapping : mutedMapping} />
    </PressHighlight>
  );
}

const styles = StyleSheet.create((theme) => ({
  button: {
    flexShrink: 0,
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[1],
    marginLeft: theme.spacing[1],
    marginRight: theme.spacing[1],
    paddingVertical: 2,
    paddingHorizontal: theme.spacing[1],
    borderRadius: theme.borderRadius.md,
  },
  buttonHovered: {
    backgroundColor: theme.colors.surface2,
  },
  label: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
  },
  labelHovered: {
    color: theme.colors.foreground,
  },
}));

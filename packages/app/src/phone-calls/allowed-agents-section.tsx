import { useCallback, useMemo, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { View } from "react-native";
import { StyleSheet } from "react-native-unistyles";
import type { PhoneCallsStatus } from "@getpaseo/protocol/messages";
import { AdaptiveModalSheet, type SheetHeader } from "@/components/adaptive-modal-sheet";
import {
  SettingsAction,
  SettingsAddRow,
  SettingsCard,
  SettingsRow,
  SettingsSection,
} from "@/components/settings";
import { Alert as InlineAlert } from "@/components/ui/alert";
import { SearchField } from "@/components/ui/search-field";
import { useAggregatedAgents, type AggregatedAgent } from "@/hooks/use-aggregated-agents";
import type { PhoneCallsModel } from "./model";

const MAX_SHOWN = 30;

/** Which agents may ring. Nobody may until the user picks one. */
export function AllowedAgentsSection({
  serverId,
  model,
  status,
}: {
  serverId: string;
  model: PhoneCallsModel;
  status: PhoneCallsStatus;
}) {
  const { t } = useTranslation();
  const { agents } = useAggregatedAgents();
  const [isAdding, setIsAdding] = useState(false);
  const open = useCallback(() => setIsAdding(true), []);
  const close = useCallback(() => setIsAdding(false), []);
  const save = useMutation({
    mutationFn: (allowedAgentIds: string[]) => model.configure({ allowedAgentIds }),
  });
  const { mutate } = save;
  const { allowedAgentIds } = status;
  const own = useMemo(
    () => agents.filter((agent) => agent.serverId === serverId),
    [agents, serverId],
  );
  const byId = useMemo(() => new Map(own.map((agent) => [agent.id, agent])), [own]);
  const others = useMemo(
    () => own.filter((agent) => !allowedAgentIds.includes(agent.id)),
    [allowedAgentIds, own],
  );
  const remove = useCallback(
    (agentId: string) => mutate(allowedAgentIds.filter((id) => id !== agentId)),
    [allowedAgentIds, mutate],
  );
  const add = useCallback(
    (agentId: string) => {
      mutate([...allowedAgentIds, agentId]);
      close();
    },
    [allowedAgentIds, close, mutate],
  );
  return (
    <SettingsSection title={t("phoneCalls.agents.section")}>
      <SettingsCard testID="phone-calls-agents">
        {allowedAgentIds.length === 0 ? (
          <SettingsRow hint={t("phoneCalls.agents.none")} />
        ) : (
          allowedAgentIds.map((id) => (
            <AgentRow
              key={id}
              id={id}
              agent={byId.get(id)}
              actionLabel={t("phoneCalls.agents.remove")}
              onPress={remove}
            />
          ))
        )}
        <SettingsAddRow
          label={t("phoneCalls.agents.add")}
          onPress={open}
          testID="phone-calls-agent-add"
        />
      </SettingsCard>
      {save.error ? (
        <InlineAlert
          size="sm"
          variant="error"
          title={t("phoneCalls.saveFailed", { message: save.error.message })}
        />
      ) : null}
      {isAdding ? <AddAgentSheet agents={others} onAdd={add} onClose={close} /> : null}
    </SettingsSection>
  );
}

function AgentRow({
  id,
  agent,
  actionLabel,
  onPress,
}: {
  id: string;
  agent: AggregatedAgent | undefined;
  actionLabel: string;
  onPress(agentId: string): void;
}) {
  const { t } = useTranslation();
  const press = useCallback(() => onPress(id), [id, onPress]);
  return (
    <SettingsAction
      label={agent?.title ?? t("phoneCalls.agents.untitled")}
      hint={agent?.cwd ?? id}
      actionLabel={actionLabel}
      onPress={press}
      testID={`phone-calls-agent-${id}`}
    />
  );
}

function AddAgentSheet({
  agents,
  onAdd,
  onClose,
}: {
  agents: AggregatedAgent[];
  onAdd(agentId: string): void;
  onClose(): void;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState("");
  const header = useMemo<SheetHeader>(() => ({ title: t("phoneCalls.agents.add") }), [t]);
  const shown = useMemo(() => {
    const words = query.trim().toLowerCase();
    return agents
      .filter((agent) => `${agent.title ?? ""} ${agent.cwd}`.toLowerCase().includes(words))
      .sort((left, right) => right.lastActivityAt.getTime() - left.lastActivityAt.getTime())
      .slice(0, MAX_SHOWN);
  }, [agents, query]);
  return (
    <AdaptiveModalSheet
      header={header}
      visible
      onClose={onClose}
      desktopMaxWidth={520}
      testID="phone-calls-agent-sheet"
    >
      <View style={styles.stack}>
        <SearchField
          value={query}
          onChangeText={setQuery}
          placeholder={t("phoneCalls.agents.search")}
          clearAccessibilityLabel={t("phoneCalls.agents.clearSearch")}
          fullWidth
          testID="phone-calls-agent-search"
        />
        <SettingsCard>
          {shown.length === 0 ? (
            <SettingsRow hint={t("phoneCalls.agents.noMatch")} />
          ) : (
            shown.map((agent) => (
              <AgentRow
                key={agent.id}
                id={agent.id}
                agent={agent}
                actionLabel={t("phoneCalls.agents.allow")}
                onPress={onAdd}
              />
            ))
          )}
        </SettingsCard>
      </View>
    </AdaptiveModalSheet>
  );
}

const styles = StyleSheet.create((theme) => ({
  stack: { gap: theme.spacing[3] },
}));

import { useCallback, useMemo, useRef, useState } from "react";
import { View } from "react-native";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { useProjects } from "@/hooks/use-projects";

export interface ArchiveProject {
  serverId: string;
  projectKey: string;
  label: string;
}

export function ArchiveProjectFilter({
  value,
  onChange,
}: {
  value: ArchiveProject | null;
  onChange(value: ArchiveProject | null): void;
}) {
  const anchorRef = useRef<View>(null);
  const [open, setOpen] = useState(false);
  const { projects } = useProjects({ enabled: true });
  const choices = useMemo(
    () =>
      projects.flatMap((project) =>
        project.hosts.flatMap((host) =>
          host.isOnline && host.projectKey
            ? [
                {
                  id: JSON.stringify([host.serverId, host.projectKey]),
                  serverId: host.serverId,
                  projectKey: host.projectKey,
                  label: [project.projectCustomName || project.projectName, host.serverName].join(
                    " · ",
                  ),
                },
              ]
            : [],
        ),
      ),
    [projects],
  );
  const show = useCallback(() => setOpen(true), []);
  const select = useCallback(
    (id: string) => {
      onChange(choices.find((choice) => choice.id === id) ?? null);
      setOpen(false);
    },
    [choices, onChange],
  );
  const label = value?.label ?? "All projects";
  return (
    <View ref={anchorRef} collapsable={false}>
      <Button size="sm" variant="ghost" onPress={show} testID="sessions-project-filter">
        {label}
      </Button>
      <Combobox
        options={[{ id: "all", label: "All projects" }, ...choices]}
        value={value ? JSON.stringify([value.serverId, value.projectKey]) : "all"}
        onSelect={select}
        searchable
        searchPlaceholder="Search projects…"
        emptyText="No projects found"
        title="Filter by project"
        open={open}
        onOpenChange={setOpen}
        anchorRef={anchorRef}
        desktopPlacement="bottom-start"
      />
    </View>
  );
}

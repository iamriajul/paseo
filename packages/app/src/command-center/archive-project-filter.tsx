import { useRef, useState } from "react";
import { View } from "react-native";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { useProjects } from "@/hooks/use-projects";

export type ArchiveProject = { serverId: string; projectId: string; label: string };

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
  const choices = projects.flatMap((project) =>
    project.hosts
      .filter((host) => host.isOnline)
      .map((host) => ({
        id: JSON.stringify([host.serverId, host.projectId]),
        serverId: host.serverId,
        projectId: host.projectId,
        label: [project.projectCustomName || project.projectName, host.serverName].join(" · "),
      })),
  );
  const label = value?.label ?? "All projects";
  return (
    <View ref={anchorRef} collapsable={false}>
      <Button
        size="sm"
        variant="ghost"
        onPress={() => setOpen(true)}
        testID="sessions-project-filter"
      >
        {label}
      </Button>
      <Combobox
        options={[{ id: "all", label: "All projects" }, ...choices]}
        value={value ? JSON.stringify([value.serverId, value.projectId]) : "all"}
        onSelect={(id) => {
          onChange(choices.find((choice) => choice.id === id) ?? null);
          setOpen(false);
        }}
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

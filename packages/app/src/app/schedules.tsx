import { useLocalSearchParams } from "expo-router";
import { HostRouteBootstrapBoundary } from "@/components/host-route-bootstrap-boundary";
import { SchedulesScreen } from "@/screens/schedules-screen";

export default function SchedulesRoute() {
  const params = useLocalSearchParams<{ serverId?: string; scheduleId?: string }>();
  const serverId = typeof params.serverId === "string" ? params.serverId : undefined;
  const scheduleId = typeof params.scheduleId === "string" ? params.scheduleId : undefined;
  return (
    <HostRouteBootstrapBoundary>
      <SchedulesScreen initialServerId={serverId} initialScheduleId={scheduleId} />
    </HostRouteBootstrapBoundary>
  );
}

import { GpuiUnavailable } from "@/components/gpui-unavailable";

/** Source shows files read-only in GPUI (`availability.gpui.ts`), so this never mounts there. */
export function FileEditorView() {
  return <GpuiUnavailable what="Source editing" />;
}

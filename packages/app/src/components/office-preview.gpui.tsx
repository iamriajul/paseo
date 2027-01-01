import { GpuiUnavailable } from "@/components/gpui-unavailable";
import type { OfficePreviewProps } from "./office-preview";

export function OfficePreview(_props: OfficePreviewProps) {
  return <GpuiUnavailable what="Office preview" />;
}

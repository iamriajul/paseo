import { GpuiUnavailable } from "@/components/gpui-unavailable";
import type { PdfPreviewProps } from "./pdf-preview";

export function PdfPreview(_props: PdfPreviewProps) {
  return <GpuiUnavailable what="PDF preview" />;
}

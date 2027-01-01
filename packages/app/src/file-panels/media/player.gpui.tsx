import { GpuiUnavailable } from "@/components/gpui-unavailable";
import type { MediaPlayerProps } from "./types";

export function MediaPlayer(_props: MediaPlayerProps) {
  return <GpuiUnavailable what="Audio and video playback" />;
}

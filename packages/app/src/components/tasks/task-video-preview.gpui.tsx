import type { StyleProp, ViewStyle } from "react-native";
import { GpuiUnavailable } from "@/components/gpui-unavailable";

export function TaskVideoPreview(_props: { uri: string; style?: StyleProp<ViewStyle> }) {
  return <GpuiUnavailable what="Video playback" />;
}

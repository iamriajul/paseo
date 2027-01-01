import { Text, View } from "react-native";
import { StyleSheet } from "react-native-unistyles";

/** Fork: stands in, in the GPUI app, for a view that needs a web view or a native player. */
export function GpuiUnavailable({ what }: { what: string }) {
  return (
    <View style={styles.container}>
      <Text style={styles.text}>{what} is not available in the GPUI app. Open it in Paseo.</Text>
    </View>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    padding: theme.spacing[4],
  },
  text: {
    color: theme.colors.foregroundMuted,
    fontSize: theme.fontSize.sm,
    textAlign: "center",
  },
}));

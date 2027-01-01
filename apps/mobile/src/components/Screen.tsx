import type { ReactNode } from "react";
import { StatusBar, StyleSheet, Text, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { useTheme } from "../theme";
import { BarButton } from "./controls";

/** A page with the dark bar at the top. It stays free of the camera hole and the system keys. */
export function Screen({
  title,
  onBack,
  actions,
  children,
}: {
  readonly title: string;
  readonly onBack?: () => void;
  readonly actions?: ReactNode;
  readonly children: ReactNode;
}) {
  const theme = useTheme();
  const insets = useSafeAreaInsets();
  return (
    <View
      style={[
        styles.screen,
        {
          backgroundColor: theme.background,
          paddingLeft: insets.left,
          paddingRight: insets.right,
          paddingBottom: insets.bottom,
        },
      ]}
    >
      <StatusBar barStyle="light-content" />
      <View style={[styles.bar, { backgroundColor: theme.bar, paddingTop: insets.top }]}>
        {onBack && <BarButton label="Back" text="‹ Back" onPress={onBack} />}
        <Text
          role="heading"
          numberOfLines={1}
          style={[styles.title, { color: theme.onBar, marginLeft: onBack ? 4 : 16 }]}
        >
          {title}
        </Text>
        {actions}
      </View>
      {children}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1 },
  bar: { flexDirection: "row", alignItems: "center", paddingRight: 8, minHeight: 56 },
  title: { flex: 1, fontSize: 20, fontWeight: "600" },
});

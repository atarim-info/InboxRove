import type { ReactNode } from "react";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { useTheme } from "../theme";

/** Android recommends at least 48 points for a finger. */
const TOUCH = 48;

export function Button({
  label,
  isPrimary = false,
  isDisabled = false,
  onPress,
}: {
  readonly label: string;
  readonly isPrimary?: boolean;
  readonly isDisabled?: boolean;
  readonly onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      role="button"
      aria-disabled={isDisabled}
      disabled={isDisabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        {
          backgroundColor: isPrimary ? theme.primary : theme.card,
          borderColor: isPrimary ? theme.primary : theme.field,
          opacity: isDisabled ? 0.5 : pressed ? 0.7 : 1,
        },
      ]}
    >
      <Text style={[styles.buttonText, { color: isPrimary ? theme.onPrimary : theme.text }]}>
        {label}
      </Text>
    </Pressable>
  );
}

/** A filter that is on or off. */
export function Toggle({
  label,
  name = label,
  isOn,
  onChange,
}: {
  readonly label: string;
  /** What a screen reader says, when the label is only a symbol. */
  readonly name?: string;
  readonly isOn: boolean;
  readonly onChange: (isOn: boolean) => void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      role="checkbox"
      aria-label={name}
      aria-checked={isOn}
      onPress={() => onChange(!isOn)}
      style={[
        styles.toggle,
        {
          backgroundColor: isOn ? theme.primary : "transparent",
          borderColor: isOn ? theme.primary : theme.field,
        },
      ]}
    >
      <Text style={{ color: isOn ? theme.onPrimary : theme.text }}>{label}</Text>
    </Pressable>
  );
}

/** A button on the dark bar at the top. */
export function BarButton({
  label,
  text,
  onPress,
}: {
  /** What a screen reader says. */
  readonly label: string;
  readonly text: string;
  readonly onPress: () => void;
}) {
  const theme = useTheme();
  return (
    <Pressable role="button" aria-label={label} onPress={onPress} style={styles.barButton}>
      <Text style={[styles.barText, { color: theme.brass }]}>{text}</Text>
    </Pressable>
  );
}

export function ErrorNote({ text }: { readonly text: string }) {
  const theme = useTheme();
  return (
    <View role="alert" style={[styles.note, { borderColor: theme.error }]}>
      <Text style={{ color: theme.text }}>{text}</Text>
    </View>
  );
}

export function Muted({ children }: { readonly children: ReactNode }) {
  return <Text style={{ color: useTheme().muted }}>{children}</Text>;
}

const styles = StyleSheet.create({
  button: {
    minHeight: TOUCH,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 16,
    borderWidth: 1,
    borderRadius: 6,
  },
  buttonText: { fontSize: 16, fontWeight: "500" },
  toggle: {
    minHeight: 36,
    justifyContent: "center",
    paddingHorizontal: 12,
    borderWidth: 1,
    borderRadius: 18,
  },
  barButton: {
    minWidth: TOUCH,
    minHeight: TOUCH,
    justifyContent: "center",
    alignItems: "center",
    paddingHorizontal: 8,
  },
  barText: { fontSize: 15, fontWeight: "600" },
  note: { borderWidth: 1, borderRadius: 6, padding: 12 },
});

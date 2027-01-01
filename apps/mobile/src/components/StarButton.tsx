import type { Message } from "@inboxrove/api-types";
import { subjectText } from "@inboxrove/client";
import { Pressable, StyleSheet, Text } from "react-native";
import { useTheme } from "../theme";

export function StarButton({
  message: { subject, isImportant },
  onChange,
}: {
  readonly message: Message;
  readonly onChange: (isImportant: boolean) => void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      role="switch"
      aria-checked={isImportant}
      aria-label={`Important: ${subjectText(subject)}`}
      onPress={() => onChange(!isImportant)}
      style={styles.button}
    >
      <Text style={[styles.star, { color: isImportant ? theme.star : theme.muted }]}>
        {isImportant ? "★" : "☆"}
      </Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: { width: 48, minHeight: 48, alignItems: "center", justifyContent: "center" },
  star: { fontSize: 24 },
});

import type { Message } from "@inboxrove/api-types";
import { senderName, subjectText } from "@inboxrove/client";
import { Pressable, StyleSheet, Text, View } from "react-native";
import { formatListTime } from "../format-time";
import { useTheme } from "../theme";
import { StarButton } from "./StarButton";

/** All texts of a message come from the sender, so they are always plain text. */
export function MessageRow({
  message,
  accountLabel,
  color,
  onOpen,
  onStar,
}: {
  readonly message: Message;
  readonly accountLabel: string;
  readonly color: string;
  readonly onOpen: () => void;
  readonly onStar: (isImportant: boolean) => void;
}) {
  const theme = useTheme();
  const { from, subject, snippet, receivedAt, unread, isNew } = message;
  const fontWeight = unread ? "700" : "400";
  return (
    <View
      style={[styles.row, { borderColor: theme.border, backgroundColor: theme.card }]}
      role="listitem"
    >
      <View style={[styles.color, { backgroundColor: color }]} />
      <Pressable
        role="button"
        aria-label={`${isNew ? "New. " : ""}${unread ? "Unread. " : ""}${senderName(from)}: ${subjectText(subject)}. ${accountLabel}`}
        onPress={onOpen}
        style={styles.content}
      >
        <View style={styles.line}>
          <Text numberOfLines={1} style={[styles.sender, { color: theme.text, fontWeight }]}>
            {senderName(from)}
          </Text>
          <Text style={{ color: theme.muted }}>{formatListTime(receivedAt)}</Text>
        </View>
        <View style={styles.line}>
          {isNew && (
            <Text style={[styles.new, { color: theme.onPrimary, backgroundColor: theme.primary }]}>
              new
            </Text>
          )}
          <Text numberOfLines={1} style={[styles.subject, { color: theme.text, fontWeight }]}>
            {subjectText(subject)}
          </Text>
        </View>
        {snippet !== null && snippet !== "" && (
          <Text numberOfLines={1} style={{ color: theme.muted }}>
            {snippet}
          </Text>
        )}
        <Text numberOfLines={1} style={[styles.account, { color }]}>
          {accountLabel}
        </Text>
      </Pressable>
      <StarButton message={message} onChange={onStar} />
    </View>
  );
}

const styles = StyleSheet.create({
  row: { flexDirection: "row", borderBottomWidth: 1 },
  color: { width: 4 },
  content: { flex: 1, minWidth: 0, gap: 2, paddingVertical: 10, paddingLeft: 12 },
  line: { flexDirection: "row", alignItems: "center", gap: 8 },
  sender: { flex: 1, fontSize: 16 },
  subject: { flex: 1, fontSize: 15 },
  new: { fontSize: 11, paddingHorizontal: 5, paddingVertical: 1, borderRadius: 4 },
  account: { fontSize: 12 },
});

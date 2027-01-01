import type { Message } from "@inboxrove/api-types";
import {
  errorText,
  loadText,
  subjectText,
  textParts,
  type ApiClient,
  type TextState,
} from "@inboxrove/client";
import { useEffect, useState } from "react";
import { Linking, ScrollView, StyleSheet, Text, View } from "react-native";
import { Button, ErrorNote, Muted } from "../components/controls";
import { Screen } from "../components/Screen";
import { StarButton } from "../components/StarButton";
import { formatDateTime } from "../format-time";
import { useTheme } from "../theme";

const LOADING: TextState = { status: "loading" };

/** The text is only in the memory of this page. It disappears when the owner goes back. */
export function MessageScreen({
  api,
  message,
  accountLabel,
  error,
  onStar,
  onBack,
}: {
  readonly api: ApiClient;
  readonly message: Message;
  readonly accountLabel: string;
  readonly error: unknown;
  readonly onStar: (isImportant: boolean) => void;
  readonly onBack: () => void;
}) {
  const theme = useTheme();
  const { id, from, to, subject, receivedAt, snippet } = message;
  const [state, setState] = useState<TextState>(LOADING);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setState(LOADING);
    loadText(api, id, controller.signal).then(
      (next) => {
        if (!controller.signal.aborted) setState(next);
      },
      // Only a message that is not open any more comes here.
      () => undefined,
    );
    return () => controller.abort();
  }, [api, id, attempt]);

  // The start of the text is there already, so the owner can read during the wait.
  const text = state.status === "ready" ? state.text : (snippet ?? "");
  const rows = [
    ["From", from || "—"],
    ["To", to || "—"],
    ["Account", accountLabel],
    ["Received", formatDateTime(receivedAt)],
  ] as const;
  return (
    <Screen title="Message" onBack={onBack}>
      <ScrollView>
        <View style={[styles.header, { backgroundColor: theme.card, borderColor: theme.border }]}>
          <View style={styles.subjectLine}>
            <Text selectable role="heading" style={[styles.subject, { color: theme.text }]}>
              {subjectText(subject)}
            </Text>
            <StarButton message={message} onChange={onStar} />
          </View>
          {rows.map(([name, value]) => (
            <View key={name} style={styles.row}>
              <Text style={[styles.name, { color: theme.muted }]}>{name}</Text>
              <Text selectable style={[styles.value, { color: theme.text }]}>
                {value}
              </Text>
            </View>
          ))}
        </View>
        <View style={styles.body}>
          {error !== null && <ErrorNote text={errorText(error)} />}
          {state.status === "failed" && (
            <>
              <ErrorNote
                text={`${state.reason}${text ? " You see only the start of the text." : ""}`}
              />
              <Button label="Try again" onPress={() => setAttempt((count) => count + 1)} />
            </>
          )}
          {text !== "" && (
            <Text selectable aria-label="Mail text" style={[styles.text, { color: theme.text }]}>
              <LinkedText text={text} state={state} />
            </Text>
          )}
          <Muted>{noteFor(state, text)}</Muted>
        </View>
      </ScrollView>
    </Screen>
  );
}

/** The sender also chooses the text of a link, so the real website is beside it. */
function LinkedText({ text, state }: { readonly text: string; readonly state: TextState }) {
  const theme = useTheme();
  return textParts(text, state.status === "ready" ? state.links : []).map((part) => {
    const { link } = part;
    if (!link) return part.text;
    return (
      <Text key={part.start}>
        <Text
          role="link"
          style={[styles.link, { color: theme.link }]}
          onPress={() => void Linking.openURL(link.url).catch(() => undefined)}
        >
          {part.text}
        </Text>
        {link.host !== null && (
          <Text style={[styles.host, { color: link.isFalse ? theme.error : theme.muted }]}>
            {link.isFalse ? ` (Careful: this opens ${link.host})` : ` (${link.host})`}
          </Text>
        )}
      </Text>
    );
  });
}

function noteFor(state: TextState, text: string): string {
  if (state.status === "loading") return "Loading the full text…";
  if (state.status === "failed") return "";
  if (text === "") return "This message has no text that InboxRove can show.";
  const cut = state.isCut ? "The message is very long, so its end is missing. " : "";
  return `${cut}InboxRove shows no pictures and no attachments. The message stays unread at the provider.`;
}

const styles = StyleSheet.create({
  header: { paddingLeft: 16, paddingBottom: 12, gap: 4, borderBottomWidth: 1 },
  subjectLine: { flexDirection: "row", alignItems: "flex-start" },
  subject: { flex: 1, fontSize: 19, fontWeight: "600", paddingTop: 12, paddingBottom: 6 },
  row: { flexDirection: "row", gap: 8, paddingRight: 16 },
  name: { width: 72 },
  value: { flex: 1 },
  body: { padding: 16, gap: 14 },
  text: { fontSize: 17, lineHeight: 26 },
  link: { textDecorationLine: "underline" },
  host: { fontSize: 14 },
});

import type { Account } from "@inboxrove/api-types";
import { describeAccount, sortAccounts, type AccountCounts, type Tone } from "@inboxrove/client";
import { useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { Button, Muted } from "../components/controls";
import { Screen } from "../components/Screen";
import { accountColors, useTheme, type Theme } from "../theme";

const toneColor = (theme: Theme, tone: Tone): string => theme[tone];

export function MailboxesScreen({
  accounts,
  counts,
  selectedId,
  serverName,
  onSelect,
  onDisconnect,
  onBack,
}: {
  readonly accounts: readonly Account[];
  readonly counts: readonly AccountCounts[];
  /** Null for all accounts. */
  readonly selectedId: string | null;
  readonly serverName: string;
  readonly onSelect: (accountId: string | null) => void;
  readonly onDisconnect: () => Promise<void>;
  readonly onBack: () => void;
}) {
  const theme = useTheme();
  const [isAsking, setIsAsking] = useState(false);
  const colors = accountColors(theme, accounts);
  const sum = (key: "newCount" | "unreadCount") =>
    counts.reduce((total, item) => total + item[key], 0);

  return (
    <Screen title="Mailboxes" onBack={onBack}>
      <ScrollView>
        <Mailbox
          name="All accounts"
          color={theme.text}
          newCount={sum("newCount")}
          unreadCount={sum("unreadCount")}
          isSelected={selectedId === null}
          onSelect={() => onSelect(null)}
        />
        {sortAccounts(accounts, "domain").map((account) => {
          const count = counts.find(({ accountId }) => accountId === account.id);
          const { text, tone, help } = describeAccount(account);
          return (
            <Mailbox
              key={account.id}
              name={account.label}
              color={colors.get(account.id) ?? theme.text}
              newCount={count?.newCount ?? 0}
              unreadCount={count?.unreadCount ?? 0}
              isSelected={selectedId === account.id}
              onSelect={() => onSelect(account.id)}
              {...(tone !== "success" && {
                state: { text, help, color: toneColor(theme, tone) },
              })}
            />
          );
        })}
        <View style={styles.phone}>
          <Muted>{`This phone is connected to ${serverName}. Add and change accounts on the web page.`}</Muted>
          {isAsking ? (
            <>
              <Text style={{ color: theme.text }}>
                This phone can then read no mail. To use it again, scan a new code.
              </Text>
              <Button label="Yes, disconnect" onPress={() => void onDisconnect()} />
              <Button label="Keep the connection" onPress={() => setIsAsking(false)} />
            </>
          ) : (
            <Button label="Disconnect this phone" onPress={() => setIsAsking(true)} />
          )}
        </View>
      </ScrollView>
    </Screen>
  );
}

function Mailbox({
  name,
  color,
  newCount,
  unreadCount,
  isSelected,
  state,
  onSelect,
}: {
  readonly name: string;
  readonly color: string;
  readonly newCount: number;
  readonly unreadCount: number;
  readonly isSelected: boolean;
  /** Only when the account does not work as usual. */
  readonly state?: { readonly text: string; readonly help: string | null; readonly color: string };
  readonly onSelect: () => void;
}) {
  const theme = useTheme();
  return (
    <Pressable
      role="button"
      aria-selected={isSelected}
      onPress={onSelect}
      style={[
        styles.mailbox,
        {
          borderColor: theme.border,
          backgroundColor: isSelected ? theme.card : "transparent",
        },
      ]}
    >
      <View style={styles.line}>
        <Text style={[styles.name, { color, fontWeight: isSelected ? "700" : "500" }]}>{name}</Text>
        {newCount > 0 && (
          <Text style={[styles.new, { color: theme.onPrimary, backgroundColor: theme.primary }]}>
            {`${newCount} new`}
          </Text>
        )}
        <Text style={{ color: theme.muted }}>{`${unreadCount} unread`}</Text>
      </View>
      {state && <Text style={[styles.state, { color: state.color }]}>{state.text}</Text>}
      {state?.help && <Muted>{`${state.help} Do this on the web page.`}</Muted>}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  mailbox: { minHeight: 52, justifyContent: "center", gap: 2, padding: 14, borderBottomWidth: 1 },
  line: { flexDirection: "row", alignItems: "center", gap: 10 },
  name: { flex: 1, fontSize: 16 },
  new: { fontSize: 12, paddingHorizontal: 6, paddingVertical: 2, borderRadius: 4 },
  state: { fontWeight: "600" },
  phone: { padding: 16, gap: 12 },
});

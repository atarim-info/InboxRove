import type { Account, Message } from "@inboxrove/api-types";
import {
  describeAccount,
  errorText,
  nextCheckText,
  type LoadedMessages,
  type MessageFilter,
} from "@inboxrove/client";
import { useEffect, useState } from "react";
import {
  FlatList,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  TextInput,
  View,
} from "react-native";
import { Button, ErrorNote, Muted, Toggle } from "../components/controls";
import { MessageRow } from "../components/MessageRow";
import { Screen } from "../components/Screen";
import { accountColors, useTheme } from "../theme";

const SEARCH_DELAY_MS = 400;

export interface MessagesData extends LoadedMessages {
  readonly accounts: readonly Account[];
  /** The filter of these messages. The owner can have a newer one already. */
  readonly filter: MessageFilter;
}

export function MessagesScreen({
  data,
  filter,
  shownAccounts,
  newCount,
  error,
  isRefreshing,
  onFilter,
  onMore,
  onCheck,
  onSeen,
  onStar,
  onOpen,
  onMailboxes,
}: {
  readonly data: MessagesData | null;
  readonly filter: MessageFilter;
  readonly shownAccounts: readonly Account[];
  readonly newCount: number;
  readonly error: unknown;
  readonly isRefreshing: boolean;
  readonly onFilter: (change: Partial<MessageFilter>) => void;
  readonly onMore: () => void;
  readonly onCheck: () => Promise<void>;
  readonly onSeen: () => Promise<void>;
  readonly onStar: (message: Message, isImportant: boolean) => void;
  readonly onOpen: (message: Message) => void;
  readonly onMailboxes: () => void;
}) {
  const theme = useTheme();
  const [searchText, setSearchText] = useState(filter.search);
  const [isPulled, setIsPulled] = useState(false);
  const [isSending, setIsSending] = useState(false);

  // Do not send a request for each letter.
  const search = searchText.trim();
  useEffect(() => {
    if (search === filter.search) return;
    const timer = setTimeout(() => onFilter({ search }), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [search, filter.search, onFilter]);

  const colors = accountColors(theme, data?.accounts ?? []);
  const labels = new Map(data?.accounts.map(({ id, label }) => [id, label]));
  const troubled = shownAccounts.filter((account) => describeAccount(account).help !== null);
  const mailbox = labels.get(filter.accountId ?? "") ?? "All accounts";

  const check = async () => {
    setIsPulled(true);
    await onCheck();
    setIsPulled(false);
  };
  const markAsSeen = async () => {
    setIsSending(true);
    await onSeen();
    setIsSending(false);
  };

  return (
    <Screen title="InboxRove">
      <Pressable
        role="button"
        aria-label={`Mailbox: ${mailbox}. Change`}
        onPress={onMailboxes}
        style={[styles.mailbox, { backgroundColor: theme.card, borderColor: theme.border }]}
      >
        <Text numberOfLines={1} style={[styles.mailboxName, { color: theme.text }]}>
          {mailbox}
        </Text>
        <Text style={{ color: theme.muted }}>Mailboxes ›</Text>
      </Pressable>
      <View style={styles.filters}>
        <TextInput
          aria-label="Search sender, recipient or subject"
          placeholder="Search"
          placeholderTextColor={theme.muted}
          maxLength={200}
          autoCapitalize="none"
          autoCorrect={false}
          returnKeyType="search"
          value={searchText}
          onChangeText={setSearchText}
          style={[
            styles.search,
            { color: theme.text, backgroundColor: theme.card, borderColor: theme.field },
          ]}
        />
        <Toggle
          label="Unread"
          isOn={filter.isUnreadOnly}
          onChange={(isUnreadOnly) => onFilter({ isUnreadOnly })}
        />
        <Toggle
          label="★"
          name="Important"
          isOn={filter.isImportantOnly}
          onChange={(isImportantOnly) => onFilter({ isImportantOnly })}
        />
      </View>
      {error !== null && (
        <View style={styles.block}>
          <ErrorNote text={errorText(error)} />
        </View>
      )}
      {troubled.length > 0 && (
        <Pressable role="button" onPress={onMailboxes} style={styles.block}>
          <Text style={{ color: theme.warning }}>
            {`New mail can be missing for: ${troubled.map(({ label }) => label).join(", ")}. See why ›`}
          </Text>
        </Pressable>
      )}
      {newCount > 0 && (
        <View style={[styles.newBar, { borderColor: theme.border }]}>
          <Text style={[styles.newCount, { color: theme.text }]}>{`${newCount} new`}</Text>
          <Button label="Mark as seen" isDisabled={isSending} onPress={() => void markAsSeen()} />
        </View>
      )}
      <FlatList
        aria-label="Messages"
        data={data?.messages ?? []}
        keyExtractor={({ id }) => id}
        keyboardShouldPersistTaps="handled"
        style={{ opacity: data && data.filter !== filter ? 0.6 : 1 }}
        refreshControl={<RefreshControl refreshing={isPulled} onRefresh={() => void check()} />}
        renderItem={({ item }) => (
          <MessageRow
            message={item}
            accountLabel={labels.get(item.accountId) ?? ""}
            color={colors.get(item.accountId) ?? theme.text}
            onOpen={() => onOpen(item)}
            onStar={(isImportant) => onStar(item, isImportant)}
          />
        )}
        ListEmptyComponent={
          <View style={styles.block}>
            <Muted>{emptyText(data, filter, error)}</Muted>
          </View>
        }
        ListFooterComponent={
          data?.hasMore ? (
            <View style={styles.block}>
              <Button label="Show older messages" isDisabled={isRefreshing} onPress={onMore} />
            </View>
          ) : undefined
        }
      />
      {data && (
        <View style={[styles.footer, { borderColor: theme.border }]}>
          <Muted>{nextCheckText(shownAccounts)}</Muted>
        </View>
      )}
    </Screen>
  );
}

function emptyText(data: MessagesData | null, filter: MessageFilter, error: unknown): string {
  if (!data) return error === null ? "Loading…" : "";
  if (data.filter !== filter) return "Loading…";
  if (data.accounts.length === 0) return "There are no accounts yet. Add one on the web page.";
  if (filter.search !== "") {
    return "No message agrees with the search. The search finds complete words only.";
  }
  if (filter.isImportantOnly) return "There are no important messages here.";
  return filter.isUnreadOnly ? "There are no unread messages." : "There are no messages.";
}

const styles = StyleSheet.create({
  mailbox: {
    minHeight: 48,
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingHorizontal: 16,
    borderBottomWidth: 1,
  },
  mailboxName: { flex: 1, fontSize: 16, fontWeight: "600" },
  filters: { flexDirection: "row", alignItems: "center", gap: 8, padding: 12 },
  search: {
    flex: 1,
    minWidth: 0,
    minHeight: 44,
    fontSize: 16,
    paddingHorizontal: 12,
    borderWidth: 1,
    borderRadius: 6,
  },
  block: { paddingHorizontal: 16, paddingVertical: 10 },
  newBar: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    paddingHorizontal: 16,
    paddingBottom: 10,
    borderBottomWidth: 1,
  },
  newCount: { fontSize: 16, fontWeight: "600" },
  footer: { paddingHorizontal: 16, paddingVertical: 6, borderTopWidth: 1 },
});

import type { Account, Message } from "@inboxrove/api-types";
import {
  ApiRequestError,
  isCheckDue,
  loadMessages,
  NO_FILTER,
  type ApiClient,
  type MessageFilter,
} from "@inboxrove/client";
import { useCallback, useEffect, useState } from "react";
import { BackHandler } from "react-native";
import { useRefresh } from "../use-refresh";
import { MailboxesScreen } from "./MailboxesScreen";
import { MessageScreen } from "./MessageScreen";
import { MessagesScreen } from "./MessagesScreen";

const CHECK_POLL_MS = 3_000;

type Page = "messages" | "mailboxes" | "message";

/** The three pages of a connected phone, and the data that they share. */
export function MainScreens({
  api,
  serverName,
  onDisconnect,
}: {
  readonly api: ApiClient;
  readonly serverName: string;
  readonly onDisconnect: () => Promise<void>;
}) {
  const [page, setPage] = useState<Page>("messages");
  const [selected, setSelected] = useState<Message | null>(null);
  const [filter, setFilter] = useState(NO_FILTER);
  const [pageCount, setPageCount] = useState(1);
  const [actionError, setActionError] = useState<unknown>(null);

  const changeFilter = useCallback((change: Partial<MessageFilter>) => {
    setFilter((current) => ({ ...current, ...change }));
    setPageCount(1);
  }, []);

  const load = useCallback(
    async (signal: AbortSignal) => {
      const { accounts } = await api.request("listAccounts", { signal });
      try {
        return { accounts, filter, ...(await loadMessages(api, filter, pageCount, signal)) };
      } catch (err) {
        // The owner disconnected the selected account on the web page.
        const isMissing = err instanceof ApiRequestError && err.code === "not_found";
        if (isMissing && filter.accountId !== null) changeFilter({ accountId: null });
        throw err;
      }
    },
    [api, filter, pageCount, changeFilter],
  );
  const { data, error, isRefreshing, refreshNow, reload } = useRefresh(load);

  // While the server checks an account, the owner waits for the result.
  useEffect(() => {
    if (!data?.accounts.some((account) => isCheckDue(account))) return;
    const timer = setTimeout(refreshNow, CHECK_POLL_MS);
    return () => clearTimeout(timer);
  }, [data, refreshNow]);

  useEffect(() => {
    if (page === "messages") return;
    const subscription = BackHandler.addEventListener("hardwareBackPress", () => {
      setPage("messages");
      return true;
    });
    return () => subscription.remove();
  }, [page]);

  const isShown = ({ id }: Account) => filter.accountId === null || filter.accountId === id;
  const shownAccounts = data?.accounts.filter(isShown) ?? [];
  const shownCounts =
    data?.counts.filter(({ accountId }) => shownAccounts.some(({ id }) => id === accountId)) ?? [];

  /** Runs one request for each account, and shows the new state after all of them. */
  const runForAccounts = async (requests: readonly Promise<unknown>[], hasErrors: boolean) => {
    setActionError(null);
    const results = await Promise.allSettled(requests);
    const failed = results.find((result) => result.status === "rejected");
    if (failed && hasErrors) setActionError(failed.reason);
    reload();
  };
  const checkNow = () =>
    runForAccounts(
      shownAccounts
        .filter(({ lifecycleState }) => lifecycleState === "active")
        .map(({ id }) => api.request("refreshAccount", { params: { id } })),
      // The list of the mailboxes shows the state of an account that the server refused.
      false,
    );
  /** The token covers only the messages that this page knew. */
  const markAsSeen = () =>
    runForAccounts(
      shownCounts
        .filter(({ newCount }) => newCount > 0)
        .map(({ accountId, publicationToken }) =>
          api.request("acknowledgeAccount", {
            params: { id: accountId },
            body: { publicationToken },
          }),
        ),
      true,
    );
  const star = async ({ id }: Message, isImportant: boolean) => {
    setActionError(null);
    try {
      const changed = await api.request("updateMessage", { params: { id }, body: { isImportant } });
      setSelected((current) => (current?.id === id ? changed : current));
    } catch (err) {
      setActionError(err);
    }
    reload();
  };

  const shownError = actionError ?? error;
  if (page === "message" && selected) {
    return (
      <MessageScreen
        api={api}
        message={data?.messages.find(({ id }) => id === selected.id) ?? selected}
        accountLabel={data?.accounts.find(({ id }) => id === selected.accountId)?.label ?? ""}
        error={actionError}
        onStar={(isImportant) => void star(selected, isImportant)}
        onBack={() => setPage("messages")}
      />
    );
  }
  if (page === "mailboxes") {
    return (
      <MailboxesScreen
        accounts={data?.accounts ?? []}
        counts={data?.counts ?? []}
        selectedId={filter.accountId}
        serverName={serverName}
        onSelect={(accountId) => {
          changeFilter({ accountId });
          setPage("messages");
        }}
        onDisconnect={onDisconnect}
        onBack={() => setPage("messages")}
      />
    );
  }
  return (
    <MessagesScreen
      data={data}
      filter={filter}
      shownAccounts={shownAccounts}
      newCount={shownCounts.reduce((sum, { newCount }) => sum + newCount, 0)}
      error={shownError}
      isRefreshing={isRefreshing}
      onFilter={changeFilter}
      onMore={() => setPageCount((count) => count + 1)}
      onCheck={checkNow}
      onSeen={markAsSeen}
      onStar={(message, isImportant) => void star(message, isImportant)}
      onOpen={(message) => {
        setActionError(null);
        setSelected(message);
        setPage("message");
      }}
      onMailboxes={() => setPage("mailboxes")}
    />
  );
}

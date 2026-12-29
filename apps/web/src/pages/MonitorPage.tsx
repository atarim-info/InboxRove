import type { Account, Message } from "@inboxrove/api-types";
import { useCallback, useEffect, useRef, useState } from "react";
import { Link } from "react-router";
import { accountColors } from "../accounts/account-color.js";
import { describeAccount } from "../accounts/account-state.js";
import { ApiRequestError, type ApiClient } from "../api/client.js";
import { Button } from "../components/controls.js";
import { CheckMailIcon, DetailsIcon } from "../components/icons.js";
import {
  MailboxList,
  readOrder,
  saveOrder,
  sortAccounts,
  type MailboxOrder,
} from "../components/MailboxList.js";
import { Shell } from "../components/Shell.js";
import { Splitter } from "../components/Splitter.js";
import { ToolButton } from "../components/Toolbar.js";
import { EmptyList } from "../messages/EmptyList.js";
import {
  NO_FILTER,
  loadMessages,
  type AccountCounts,
  type MessageFilter,
} from "../messages/load-messages.js";
import { MessageDetails } from "../messages/MessageDetails.js";
import { MessageColumns, MessageRow } from "../messages/MessageRow.js";
import { NewMailBar } from "../messages/NewMailBar.js";
import { StatusLine } from "../messages/StatusLine.js";
import { useCheckPoll } from "../refresh/use-check-poll.js";
import { useVisibleRefresh } from "../refresh/use-visible-refresh.js";

const SEARCH_DELAY_MS = 300;

export function MonitorPage({
  api,
  signOut,
  onCounts,
}: {
  readonly api: ApiClient;
  readonly signOut: () => Promise<void>;
  /** Gets the counts of all accounts after each refresh. */
  readonly onCounts: (counts: readonly AccountCounts[]) => void;
}) {
  const [filter, setFilter] = useState(NO_FILTER);
  const [searchText, setSearchText] = useState("");
  const [pageCount, setPageCount] = useState(1);
  const [selected, setSelected] = useState<Message | null>(null);
  const [hasDetails, setHasDetails] = useState(true);
  const [order, setOrder] = useState(readOrder);
  const [mailboxWidth, setMailboxWidth] = useState(280);
  const [detailsHeight, setDetailsHeight] = useState(40);
  const [isSending, setIsSending] = useState(false);
  const [actionError, setActionError] = useState<unknown>(null);
  const areas = useRef<HTMLDivElement>(null);

  const changeFilter = useCallback((change: Partial<MessageFilter>) => {
    setFilter((current) => ({ ...current, ...change }));
    setPageCount(1);
  }, []);
  const clearFilter = () => {
    setSearchText("");
    changeFilter({ search: "", isUnreadOnly: false, isImportantOnly: false });
  };

  // Do not send a request for each key.
  const search = searchText.trim();
  useEffect(() => {
    if (search === filter.search) return;
    const timer = setTimeout(() => changeFilter({ search }), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [search, filter.search, changeFilter]);

  const load = useCallback(
    async (signal: AbortSignal) => {
      const { accounts } = await api.request("listAccounts", { signal });
      try {
        return { accounts, filter, ...(await loadMessages(api, filter, pageCount, signal)) };
      } catch (err) {
        // Another tab disconnected the selected account.
        const isMissing = err instanceof ApiRequestError && err.code === "not_found";
        if (isMissing && filter.accountId !== null) changeFilter({ accountId: null });
        throw err;
      }
    },
    [api, filter, pageCount, changeFilter],
  );
  const { data, error, isRefreshing, refreshNow, reload } = useVisibleRefresh(load);
  useCheckPoll(data?.accounts, refreshNow);
  const counts = data?.counts;
  useEffect(() => {
    if (counts) onCounts(counts);
  }, [counts, onCounts]);

  const inFilter = ({ id }: Account) => filter.accountId === null || filter.accountId === id;
  const shownAccounts = data?.accounts.filter(inFilter) ?? [];
  const labels = new Map(data?.accounts.map(({ id, label }) => [id, label]));
  const colors = accountColors(data?.accounts ?? []);
  // A refresh can bring a new state of the selected message.
  const message = data?.messages.find(({ id }) => id === selected?.id) ?? selected;

  const shownCounts =
    data?.counts.filter((item) => shownAccounts.some(({ id }) => id === item.accountId)) ?? [];

  /** The API has one request for each account. The token covers only what this page showed. */
  const acknowledge = async () => {
    setIsSending(true);
    setActionError(null);
    const results = await Promise.allSettled(
      shownCounts
        .filter(({ newCount }) => newCount > 0)
        .map(({ accountId, publicationToken }) =>
          api.request("acknowledgeAccount", {
            params: { id: accountId },
            body: { publicationToken },
          }),
        ),
    );
    const failed = results.find((result) => result.status === "rejected");
    if (failed) setActionError(failed.reason);
    setIsSending(false);
    reload();
  };

  const star = async ({ id }: Message, isImportant: boolean) => {
    setActionError(null);
    try {
      const changed = await api.request("updateMessage", {
        params: { id },
        body: { isImportant },
      });
      // With the filter, the open message can leave the list. The details still show its new state.
      setSelected((current) => (current?.id === id ? changed : current));
    } catch (err) {
      setActionError(err);
    }
    reload();
  };

  /** Asks the worker for a check of the shown accounts, and shows the messages again. */
  const checkNow = async () => {
    setActionError(null);
    const active = shownAccounts.filter(({ lifecycleState }) => lifecycleState === "active");
    // The reload shows the state of an account that the server refused.
    await Promise.allSettled(
      active.map(({ id }) => api.request("refreshAccount", { params: { id } })),
    );
    reload();
  };

  return (
    <Shell
      title="Messages"
      signOut={signOut}
      error={actionError ?? error}
      actions={
        <>
          <ToolButton
            icon={<CheckMailIcon />}
            // Before the first answer, no account is known, so a check would do nothing.
            disabled={!data && error === null}
            onClick={() => void checkNow()}
            aria-busy={isRefreshing}
          >
            Check mail
          </ToolButton>
          <ToolButton
            icon={<DetailsIcon />}
            aria-expanded={hasDetails}
            onClick={() => setHasDetails(!hasDetails)}
          >
            {hasDetails ? "Hide details" : "Show details"}
          </ToolButton>
        </>
      }
    >
      <div
        ref={areas}
        className="flex min-h-0 flex-1 flex-col sm:flex-row"
        style={{ "--mailboxes": `${mailboxWidth}px` } as React.CSSProperties}
      >
        <nav
          aria-label="Mailboxes"
          className="max-h-1/3 shrink-0 overflow-y-auto border-b border-border bg-card sm:max-h-none sm:w-(--mailboxes) sm:border-b-0"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 px-2 py-1">
            <h2 className="text-xs font-medium text-muted-foreground uppercase">Mailboxes</h2>
            <select
              aria-label="Sort mailboxes"
              value={order}
              onChange={(event) => {
                const next = event.target.value as MailboxOrder;
                setOrder(next);
                saveOrder(next);
              }}
              className="rounded border border-field bg-background px-1 text-xs"
            >
              <option value="name">By name</option>
              <option value="domain">By domain</option>
            </select>
          </div>
          {data && (
            <MailboxList
              accounts={sortAccounts(data.accounts, order)}
              counts={data.counts}
              colors={colors}
              selectedId={filter.accountId}
              onSelect={(accountId) => changeFilter({ accountId })}
            />
          )}
        </nav>
        <Splitter
          label="Width of the mailboxes"
          orientation="vertical"
          value={mailboxWidth}
          min={140}
          max={400}
          onChange={setMailboxWidth}
          valueAt={(event) => event.clientX - (areas.current?.getBoundingClientRect().left ?? 0)}
          className="hidden sm:block"
        />
        <main
          className="flex min-h-0 min-w-0 flex-1 flex-col"
          style={{ "--details": `${detailsHeight}%` } as React.CSSProperties}
        >
          <h1 className="sr-only">Messages</h1>
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-3 py-1.5">
            <p className="max-w-full truncate text-sm">
              {`View: ${labels.get(filter.accountId ?? "") ?? "All accounts"}`}
            </p>
            <label className="flex items-center gap-1.5 text-sm">
              <input
                type="checkbox"
                checked={filter.isUnreadOnly}
                onChange={(event) => changeFilter({ isUnreadOnly: event.target.checked })}
              />
              Unread
            </label>
            <label className="flex items-center gap-1.5 text-sm">
              <input
                type="checkbox"
                checked={filter.isImportantOnly}
                onChange={(event) => changeFilter({ isImportantOnly: event.target.checked })}
              />
              Important
            </label>
            <input
              type="search"
              aria-label="Search sender, recipient or subject"
              placeholder="Search sender, recipient or subject"
              maxLength={200}
              value={searchText}
              onChange={(event) => setSearchText(event.target.value)}
              className="ml-auto w-full max-w-sm rounded border border-field bg-background px-2.5 py-1 text-sm"
            />
          </div>
          <StaleNote accounts={shownAccounts} />
          <NewMailBar
            counts={shownCounts}
            isOneAccount={filter.accountId !== null}
            isSending={isSending}
            onAcknowledge={() => void acknowledge()}
          />
          <section
            aria-label="Messages"
            aria-busy={isRefreshing}
            className={`@container min-h-0 flex-1 overflow-y-auto bg-card ${data && data.filter !== filter ? "opacity-60" : ""}`}
          >
            {!data && error === null && (
              <p role="status" className="p-4 text-sm">
                Loading…
              </p>
            )}
            {data?.messages.length === 0 && data.filter === filter && (
              <EmptyList accounts={shownAccounts} filter={filter} onClear={clearFilter} />
            )}
            {data && data.messages.length > 0 && (
              <>
                <MessageColumns />
                <ul>
                  {data.messages.map((item) => (
                    <MessageRow
                      key={item.id}
                      message={item}
                      accountLabel={labels.get(item.accountId) ?? ""}
                      color={colors.get(item.accountId) ?? ""}
                      isSelected={item.id === message?.id}
                      onSelect={(next) => {
                        setSelected(next);
                        setHasDetails(true);
                      }}
                      onStar={(item, isImportant) => void star(item, isImportant)}
                    />
                  ))}
                </ul>
              </>
            )}
            {data?.hasMore && (
              <div className="p-3 text-center">
                <Button disabled={isRefreshing} onClick={() => setPageCount(pageCount + 1)}>
                  Show older messages
                </Button>
              </div>
            )}
          </section>
          {hasDetails && (
            <>
              <Splitter
                label="Height of the details"
                orientation="horizontal"
                value={detailsHeight}
                min={15}
                max={80}
                onChange={setDetailsHeight}
                valueAt={(event) => {
                  const area = event.currentTarget.parentElement?.getBoundingClientRect();
                  return area ? ((area.bottom - event.clientY) / area.height) * 100 : detailsHeight;
                }}
              />
              <section
                aria-label="Mail details"
                className="h-(--details) shrink-0 overflow-y-auto bg-card"
              >
                {message ? (
                  <MessageDetails
                    api={api}
                    message={message}
                    account={data?.accounts.find(({ id }) => id === message.accountId)}
                    onStar={(item, isImportant) => void star(item, isImportant)}
                  />
                ) : (
                  <p className="p-3 text-sm text-muted-foreground">
                    Select a message to see its details.
                  </p>
                )}
              </section>
            </>
          )}
        </main>
      </div>
      {data && <StatusLine accounts={shownAccounts} counts={shownCounts} />}
    </Shell>
  );
}

/** Names the accounts whose messages can be old. */
function StaleNote({ accounts }: { readonly accounts: readonly Account[] }) {
  const old = accounts.filter(
    ({ health, lifecycleState }) =>
      health.isStale || health.status === "failed" || lifecycleState !== "active",
  );
  if (old.length === 0) return null;
  const names = old.map((account) => `${account.label} (${describeAccount(account).text})`);
  return (
    <p role="status" className="border-b border-border bg-card px-3 py-1.5 text-sm">
      {`New mail can be missing for: ${names.join(", ")}. `}
      <Link to="/accounts" className="text-primary underline">
        See why
      </Link>
    </p>
  );
}

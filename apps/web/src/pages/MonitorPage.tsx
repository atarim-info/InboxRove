import { useCallback, useState } from "react";
import type { ApiClient } from "../api/client.js";
import { errorText } from "../api/error-text.js";
import { Button, ErrorNote } from "../components/controls.js";
import { MailboxList } from "../components/MailboxList.js";
import { useVisibleRefresh } from "../refresh/use-visible-refresh.js";

export function MonitorPage({
  api,
  signOut,
}: {
  readonly api: ApiClient;
  readonly signOut: () => Promise<void>;
}) {
  const loadAccounts = useCallback(
    async (signal: AbortSignal) => (await api.request("listAccounts", { signal })).accounts,
    [api],
  );
  const { data: accounts, error, isRefreshing, refreshNow } = useVisibleRefresh(loadAccounts);
  const [signOutError, setSignOutError] = useState<unknown>(null);
  const shownError = signOutError ?? error;

  return (
    <div className="flex h-dvh flex-col">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-border bg-sidebar px-3 py-2">
        <h1 className="font-semibold">InboxRove</h1>
        <div className="flex items-center gap-2">
          <Button onClick={refreshNow} aria-busy={isRefreshing}>
            Refresh
          </Button>
          <Button onClick={() => void signOut().catch(setSignOutError)}>Sign out</Button>
        </div>
      </header>
      {shownError !== null && (
        <div className="border-b border-border p-2">
          <ErrorNote>{errorText(shownError)}</ErrorNote>
        </div>
      )}
      <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
        <nav
          aria-label="Mailboxes"
          className="max-h-1/3 shrink-0 overflow-y-auto border-b border-border bg-sidebar p-2 sm:max-h-none sm:w-60 sm:border-r sm:border-b-0"
        >
          <h2 className="px-2 pb-1 text-xs font-medium text-muted-foreground uppercase">
            Mailboxes
          </h2>
          {accounts && <MailboxList accounts={accounts} />}
          {!accounts && error === null && (
            <p className="px-2 text-sm text-muted-foreground">Loading…</p>
          )}
        </nav>
        <main className="min-w-0 flex-1 overflow-y-auto p-4 text-sm text-muted-foreground">
          The message list is not ready yet.
        </main>
      </div>
    </div>
  );
}

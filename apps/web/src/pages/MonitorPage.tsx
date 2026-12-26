import { useCallback } from "react";
import { Link } from "react-router";
import type { ApiClient } from "../api/client.js";
import { Button } from "../components/controls.js";
import { MailboxList } from "../components/MailboxList.js";
import { Shell } from "../components/Shell.js";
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

  return (
    <Shell
      signOut={signOut}
      error={error}
      actions={
        <Button onClick={refreshNow} aria-busy={isRefreshing}>
          Refresh
        </Button>
      }
    >
      <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
        <nav
          aria-label="Mailboxes"
          className="max-h-1/3 shrink-0 overflow-y-auto border-b border-border bg-sidebar p-2 sm:max-h-none sm:w-60 sm:border-r sm:border-b-0"
        >
          <div className="flex items-baseline justify-between gap-2 px-2 pb-1">
            <h2 className="text-xs font-medium text-muted-foreground uppercase">Mailboxes</h2>
            <Link to="/accounts" className="text-xs text-primary underline">
              Manage accounts
            </Link>
          </div>
          {accounts && <MailboxList accounts={accounts} />}
          {!accounts && error === null && (
            <p className="px-2 text-sm text-muted-foreground">Loading…</p>
          )}
        </nav>
        <main className="min-w-0 flex-1 overflow-y-auto p-4 text-sm text-muted-foreground">
          The message list is not ready yet.
        </main>
      </div>
    </Shell>
  );
}

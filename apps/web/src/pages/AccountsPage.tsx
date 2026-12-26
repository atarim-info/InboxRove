import { useCallback } from "react";
import { Link, useSearchParams } from "react-router";
import { AccountCard } from "../accounts/AccountCard.js";
import type { ApiClient } from "../api/client.js";
import { ErrorNote, LINK_BUTTON_CLASS } from "../components/controls.js";
import { Shell } from "../components/Shell.js";
import { useCheckPoll } from "../refresh/use-check-poll.js";
import { useVisibleRefresh } from "../refresh/use-visible-refresh.js";

export function AccountsPage({
  api,
  signOut,
}: {
  readonly api: ApiClient;
  readonly signOut: () => Promise<void>;
}) {
  const load = useCallback(
    async (signal: AbortSignal) => (await api.request("listAccounts", { signal })).accounts,
    [api],
  );
  const { data: accounts, error, refreshNow, reload } = useVisibleRefresh(load);

  const [search] = useSearchParams();

  useCheckPoll(accounts ?? undefined, refreshNow);

  return (
    <Shell title="Accounts" signOut={signOut} error={error}>
      <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-4 overflow-y-auto p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-lg font-semibold">Accounts</h1>
          <Link to="/accounts/new" className={LINK_BUTTON_CLASS}>
            Add an account
          </Link>
        </div>
        {search.get("signin") === "failed" && (
          <ErrorNote>
            The Google sign-in did not finish. Select &quot;Sign in with Google&quot; to try again.
          </ErrorNote>
        )}
        {!accounts && error === null && <p role="status">Loading…</p>}
        {accounts?.length === 0 && (
          <p className="text-sm text-muted-foreground">There are no accounts yet.</p>
        )}
        <ul className="flex flex-col gap-3">
          {accounts?.map((account) => (
            <AccountCard key={account.id} api={api} account={account} onChanged={reload} />
          ))}
        </ul>
      </main>
    </Shell>
  );
}

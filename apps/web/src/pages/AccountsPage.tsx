import { useCallback, useEffect } from "react";
import { Link } from "react-router";
import { AccountCard } from "../accounts/AccountCard.js";
import { isCheckDue } from "../accounts/account-state.js";
import type { ApiClient } from "../api/client.js";
import { LINK_BUTTON_CLASS } from "../components/controls.js";
import { Shell } from "../components/Shell.js";
import { useVisibleRefresh } from "../refresh/use-visible-refresh.js";

/** While a check runs, the owner waits for its result. */
const CHECK_POLL_MS = 3_000;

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

  useEffect(() => {
    if (!accounts?.some((account) => isCheckDue(account))) return;
    const timer = setTimeout(refreshNow, CHECK_POLL_MS);
    return () => clearTimeout(timer);
  }, [accounts, refreshNow]);

  return (
    <Shell signOut={signOut} error={error}>
      <main className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-4 overflow-y-auto p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h1 className="text-lg font-semibold">Accounts</h1>
          <Link to="/accounts/new" className={LINK_BUTTON_CLASS}>
            Add an account
          </Link>
        </div>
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

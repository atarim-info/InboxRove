import { type ApiClient, sortAccounts } from "@inboxrove/client";
import { useCallback, useRef, useState } from "react";
import { Link, useSearchParams } from "react-router";
import { accountColors } from "../accounts/account-color.js";
import { AccountDetails } from "../accounts/AccountDetails.js";
import { AccountList } from "../accounts/AccountList.js";
import {
  firstToShow,
  readSelectedAccount,
  saveSelectedAccount,
} from "../accounts/selected-account.js";
import { ErrorNote, LINK_BUTTON_CLASS } from "../components/controls.js";
import { readOrder } from "../components/MailboxList.js";
import { Shell } from "../components/Shell.js";
import { Splitter } from "../components/Splitter.js";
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
  const { data, error, refreshNow, reload } = useVisibleRefresh(load);
  const [search] = useSearchParams();
  const [selectedId, setSelectedId] = useState(readSelectedAccount);
  const [listWidth, setListWidth] = useState(300);
  const areas = useRef<HTMLDivElement>(null);

  useCheckPoll(data ?? undefined, refreshNow);

  // The same order as on the page with the messages.
  const accounts = sortAccounts(data ?? [], readOrder());
  const selected = accounts.find(({ id }) => id === selectedId) ?? firstToShow(accounts);
  // Keep the first choice of the page too. Else a refresh could change the account while the
  // owner types a password.
  if (selected && selected.id !== selectedId) setSelectedId(selected.id);

  const select = (id: string) => {
    setSelectedId(id);
    saveSelectedAccount(id);
  };

  return (
    <Shell title="Accounts" signOut={signOut} error={error}>
      <main
        ref={areas}
        className="flex min-h-0 flex-1 flex-col sm:flex-row"
        style={{ "--accounts": `${listWidth}px` } as React.CSSProperties}
      >
        <div className="flex max-h-2/5 shrink-0 flex-col border-b border-border bg-card sm:max-h-none sm:w-(--accounts) sm:border-b-0">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border p-2">
            <h1 className="font-semibold">Accounts</h1>
            <Link to="/accounts/new" className={LINK_BUTTON_CLASS}>
              Add an account
            </Link>
          </div>
          <nav aria-label="Accounts" className="min-h-0 flex-1 overflow-y-auto">
            {!data && error === null && (
              <p role="status" className="p-2 text-sm">
                Loading…
              </p>
            )}
            {data?.length === 0 && (
              <p className="p-2 text-sm text-muted-foreground">There are no accounts yet.</p>
            )}
            <AccountList
              accounts={accounts}
              colors={accountColors(data ?? [])}
              selectedId={selected?.id}
              onSelect={select}
            />
          </nav>
        </div>
        <Splitter
          label="Width of the account list"
          orientation="vertical"
          value={listWidth}
          min={200}
          max={500}
          onChange={setListWidth}
          valueAt={(event) => event.clientX - (areas.current?.getBoundingClientRect().left ?? 0)}
          className="hidden sm:block"
        />
        <div className="flex min-h-0 min-w-0 flex-1 flex-col gap-3 overflow-y-auto p-4">
          {search.get("signin") === "failed" && (
            <ErrorNote>
              The Google sign-in did not finish. Select &quot;Sign in with Google&quot; to try
              again.
            </ErrorNote>
          )}
          {selected && (
            // With the key, another account starts without the open form of this one.
            <AccountDetails
              key={selected.id}
              api={api}
              account={selected}
              onChanged={reload}
              onGoogle={() => saveSelectedAccount(selected.id)}
            />
          )}
        </div>
      </main>
    </Shell>
  );
}

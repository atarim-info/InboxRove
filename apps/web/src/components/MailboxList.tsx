import type { Account } from "@inboxrove/api-types";
import { connectorName, describeAccount } from "../accounts/account-state.js";
import { StateDot } from "../accounts/StateDot.js";

export function MailboxList({ accounts }: { readonly accounts: readonly Account[] }) {
  if (accounts.length === 0) {
    return <p className="px-2 text-sm text-muted-foreground">There are no accounts yet.</p>;
  }
  return (
    <ul className="flex flex-col gap-1">
      {accounts.map((account) => {
        const { text, tone } = describeAccount(account);
        return (
          <li key={account.id} className="flex items-baseline gap-2 rounded px-2 py-1">
            <StateDot tone={tone} />
            <div className="min-w-0">
              <div className="truncate text-sm font-medium" title={account.label}>
                {account.label}
              </div>
              <div className="text-xs text-muted-foreground">
                {`${connectorName(account)} · ${text}`}
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

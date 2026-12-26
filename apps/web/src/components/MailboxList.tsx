import type { Account } from "@inboxrove/api-types";
import type { ReactNode } from "react";
import { connectorName, describeAccount } from "../accounts/account-state.js";
import { StateDot } from "../accounts/StateDot.js";

export type MailboxOrder = "name" | "domain";

export function sortAccounts(accounts: readonly Account[], order: MailboxOrder): Account[] {
  const keyOf = ({ label }: Account): string => {
    const [name = "", domain = ""] = label.split("@");
    return order === "domain" ? `${domain}@${name}` : `${name}@${domain}`;
  };
  return [...accounts].sort((a, b) => keyOf(a).localeCompare(keyOf(b)));
}

export function MailboxList({
  accounts,
  newCounts,
  selectedId,
  onSelect,
}: {
  readonly accounts: readonly Account[];
  /** The number of new messages for each account ID. */
  readonly newCounts: ReadonlyMap<string, number>;
  /** Null for all accounts. */
  readonly selectedId: string | null;
  readonly onSelect: (accountId: string | null) => void;
}) {
  const total = [...newCounts.values()].reduce((sum, count) => sum + count, 0);
  return (
    <ul className="flex flex-col gap-0.5">
      <MailboxItem
        isSelected={selectedId === null}
        newCount={total}
        onSelect={() => onSelect(null)}
      >
        <span className="text-sm font-medium">All accounts</span>
      </MailboxItem>
      {accounts.map((account) => {
        const { text, tone } = describeAccount(account);
        return (
          <MailboxItem
            key={account.id}
            isSelected={selectedId === account.id}
            newCount={newCounts.get(account.id) ?? 0}
            onSelect={() => onSelect(account.id)}
          >
            <span className="flex items-baseline gap-2">
              <StateDot tone={tone} />
              <span className="min-w-0">
                <span className="block truncate text-sm font-medium" title={account.label}>
                  {account.label}
                </span>
                <span className="block text-xs text-muted-foreground">
                  {`${connectorName(account)} · ${text}`}
                </span>
              </span>
            </span>
          </MailboxItem>
        );
      })}
    </ul>
  );
}

function MailboxItem({
  isSelected,
  newCount,
  onSelect,
  children,
}: {
  readonly isSelected: boolean;
  readonly newCount: number;
  readonly onSelect: () => void;
  readonly children: ReactNode;
}) {
  return (
    <li>
      <button
        type="button"
        aria-current={isSelected}
        onClick={onSelect}
        className={`flex w-full cursor-pointer items-start justify-between gap-2 rounded border px-2 py-1 text-left ${
          isSelected ? "border-primary bg-background" : "border-transparent hover:bg-background"
        }`}
      >
        <span className="min-w-0">{children}</span>
        {newCount > 0 && (
          <span className="shrink-0 rounded bg-primary px-1.5 text-xs text-primary-foreground tabular-nums">
            {newCount}
            <span className="sr-only"> new</span>
          </span>
        )}
      </button>
    </li>
  );
}

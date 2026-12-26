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
  selectedId,
  onSelect,
}: {
  readonly accounts: readonly Account[];
  /** Null for all accounts. */
  readonly selectedId: string | null;
  readonly onSelect: (accountId: string | null) => void;
}) {
  return (
    <ul className="flex flex-col gap-0.5">
      <MailboxItem isSelected={selectedId === null} onSelect={() => onSelect(null)}>
        <span className="text-sm font-medium">All accounts</span>
      </MailboxItem>
      {accounts.map((account) => {
        const { text, tone } = describeAccount(account);
        return (
          <MailboxItem
            key={account.id}
            isSelected={selectedId === account.id}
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
  onSelect,
  children,
}: {
  readonly isSelected: boolean;
  readonly onSelect: () => void;
  readonly children: ReactNode;
}) {
  return (
    <li>
      <button
        type="button"
        aria-current={isSelected}
        onClick={onSelect}
        className={`w-full cursor-pointer rounded border px-2 py-1 text-left ${
          isSelected ? "border-primary bg-background" : "border-transparent hover:bg-background"
        }`}
      >
        {children}
      </button>
    </li>
  );
}

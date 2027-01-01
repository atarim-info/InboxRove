import type { Account } from "@inboxrove/api-types";
import { connectorName, describeAccount } from "../accounts/account-state.js";
import { StateDot } from "../accounts/StateDot.js";
import type { AccountCounts } from "../messages/load-messages.js";

export type MailboxOrder = "name" | "domain";

const ORDER_KEY = "inboxrove.mailbox-order";

/** The order that the owner chose in this browser. Some privacy settings block the storage. */
export function readOrder(): MailboxOrder {
  try {
    return localStorage.getItem(ORDER_KEY) === "name" ? "name" : "domain";
  } catch {
    return "domain";
  }
}

export function saveOrder(order: MailboxOrder): void {
  try {
    localStorage.setItem(ORDER_KEY, order);
  } catch {
    // The order is then correct only until the next reload.
  }
}

/** For a label without an address, such as "Work". */
function domainOf({ connectorKind, username }: Account): string {
  return connectorKind === "gmail" ? "gmail.com" : (username?.split("@")[1] ?? "");
}

export function sortAccounts(accounts: readonly Account[], order: MailboxOrder): Account[] {
  const keyOf = (account: Account): string => {
    const [name = "", domain = ""] = account.label.split("@");
    return order === "domain" ? `${domain || domainOf(account)}@${name}` : `${name}@${domain}`;
  };
  return [...accounts].sort((a, b) => keyOf(a).localeCompare(keyOf(b)));
}

const GRID = "grid grid-cols-[minmax(0,1fr)_3rem_2.25rem] items-baseline gap-x-1 px-2";

export function MailboxList({
  accounts,
  counts,
  colors,
  selectedId,
  onSelect,
}: {
  readonly accounts: readonly Account[];
  readonly counts: readonly AccountCounts[];
  /** The class for the text color of each account ID. */
  readonly colors: ReadonlyMap<string, string>;
  /** Null for all accounts. */
  readonly selectedId: string | null;
  readonly onSelect: (accountId: string | null) => void;
}) {
  const sum = (key: "newCount" | "unreadCount") =>
    counts.reduce((total, item) => total + item[key], 0);
  return (
    <>
      <div
        aria-hidden="true"
        className={`${GRID} border-b border-border py-1 text-xs text-muted-foreground`}
      >
        <span>Account</span>
        <span className="text-right">Unread</span>
        <span className="text-right">New</span>
      </div>
      <ul>
        <MailboxItem
          name="All accounts"
          isSelected={selectedId === null}
          unreadCount={sum("unreadCount")}
          newCount={sum("newCount")}
          onSelect={() => onSelect(null)}
        />
        {accounts.map((account) => {
          const count = counts.find(({ accountId }) => accountId === account.id);
          return (
            <MailboxItem
              key={account.id}
              name={account.label}
              account={account}
              color={colors.get(account.id)}
              isSelected={selectedId === account.id}
              unreadCount={count?.unreadCount ?? 0}
              newCount={count?.newCount ?? 0}
              onSelect={() => onSelect(account.id)}
            />
          );
        })}
      </ul>
    </>
  );
}

function MailboxItem({
  name,
  account,
  color = "",
  isSelected,
  unreadCount,
  newCount,
  onSelect,
}: {
  readonly name: string;
  /** Not given for the line of all accounts. */
  readonly account?: Account;
  readonly color?: string | undefined;
  readonly isSelected: boolean;
  readonly unreadCount: number;
  readonly newCount: number;
  readonly onSelect: () => void;
}) {
  return (
    <li>
      <button
        type="button"
        aria-current={isSelected}
        onClick={onSelect}
        className={`${GRID} w-full cursor-pointer py-0.5 text-left text-[0.8125rem] leading-snug ${color} ${
          isSelected ? "bg-accent" : "hover:bg-background"
        }`}
      >
        <span className={`truncate ${unreadCount > 0 ? "font-semibold" : ""}`} title={name}>
          {name}
        </span>
        <span className="text-right tabular-nums">
          {unreadCount}
          <span className="sr-only"> unread </span>
        </span>
        <span className="text-right font-semibold tabular-nums">
          {newCount > 0 && (
            <>
              {newCount}
              <span className="sr-only"> new </span>
            </>
          )}
        </span>
        {account && <MailboxState account={account} />}
      </button>
    </li>
  );
}

/** A line below the name, but only when the owner must know something about the account. */
function MailboxState({ account }: { readonly account: Account }) {
  const { text, tone } = describeAccount(account);
  return (
    <span
      className={
        tone === "success"
          ? "sr-only"
          : "col-span-3 flex items-center gap-1.5 text-xs text-muted-foreground"
      }
    >
      <StateDot tone={tone} />
      {`${connectorName(account)} · ${text}`}
    </span>
  );
}

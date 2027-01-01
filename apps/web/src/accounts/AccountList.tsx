import type { Account } from "@inboxrove/api-types";
import { connectorName, describeAccount } from "./account-state.js";
import { StateDot } from "./StateDot.js";

export function AccountList({
  accounts,
  colors,
  selectedId,
  onSelect,
}: {
  readonly accounts: readonly Account[];
  /** The class for the text color of each account ID. */
  readonly colors: ReadonlyMap<string, string>;
  readonly selectedId: string | undefined;
  readonly onSelect: (accountId: string) => void;
}) {
  return (
    <ul>
      {accounts.map((account) => {
        const { id, label } = account;
        const { text, tone } = describeAccount(account);
        return (
          <li key={id}>
            <button
              type="button"
              aria-current={id === selectedId}
              onClick={() => onSelect(id)}
              className={`w-full cursor-pointer px-2 py-1 text-left text-[0.8125rem] leading-snug ${
                id === selectedId ? "bg-accent" : "hover:bg-background"
              }`}
            >
              <span
                title={label}
                className={`block truncate font-semibold ${colors.get(id) ?? ""}`}
              >
                {label}
              </span>
              <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <StateDot tone={tone} />
                {`${connectorName(account)} · ${text}`}
              </span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

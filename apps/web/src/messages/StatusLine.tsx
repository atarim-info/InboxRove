import type { Account } from "@inboxrove/api-types";
import { isCheckDue } from "../accounts/account-state.js";
import type { AccountCounts } from "./load-messages.js";

export function nextCheckText(accounts: readonly Account[], now = Date.now()): string {
  if (accounts.some((account) => isCheckDue(account, now))) return "Checking now";
  const times = accounts.flatMap(({ lifecycleState, nextDueAt }) =>
    lifecycleState === "active" && nextDueAt !== null ? [Date.parse(nextDueAt)] : [],
  );
  if (times.length === 0) return "No check is planned";
  const minutes = Math.ceil((Math.min(...times) - now) / 60_000);
  return `${minutes} ${minutes === 1 ? "minute" : "minutes"} until the next check`;
}

/** The line at the bottom of the window. */
export function StatusLine({
  accounts,
  counts,
}: {
  /** The accounts that the filter includes. */
  readonly accounts: readonly Account[];
  readonly counts: readonly AccountCounts[];
}) {
  const sum = (key: "newCount" | "unreadCount" | "totalCount") =>
    counts.reduce((total, item) => total + item[key], 0);
  const cells = [
    `New: ${sum("newCount")}`,
    `Unread: ${sum("unreadCount")}`,
    `Total: ${sum("totalCount")}`,
    nextCheckText(accounts),
  ];
  return (
    <footer className="flex flex-wrap divide-x divide-border border-t border-border bg-background py-1 text-xs tabular-nums">
      {cells.map((text) => (
        <span key={text} className="px-3">
          {text}
        </span>
      ))}
    </footer>
  );
}

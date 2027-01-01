import type { Account } from "@inboxrove/api-types";
import { type AccountCounts, nextCheckText } from "@inboxrove/client";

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

import type { Message } from "@inboxrove/api-types";
import { formatDateTime, formatShortTime } from "../format-time.js";
import { senderName, subjectText } from "./message-text.js";

export function MessageRow({
  message,
  isSelected,
  onSelect,
}: {
  readonly message: Message;
  readonly isSelected: boolean;
  readonly onSelect: (message: Message) => void;
}) {
  const { from, subject, unread, isNew, receivedAt } = message;
  return (
    <li className="border-b border-border">
      <button
        type="button"
        aria-current={isSelected}
        onClick={() => onSelect(message)}
        className={`flex w-full cursor-pointer flex-wrap items-baseline gap-x-3 px-3 py-1.5 text-left text-sm sm:flex-nowrap ${
          isSelected ? "bg-accent" : "hover:bg-sidebar"
        }`}
      >
        <span className="flex min-w-0 flex-1 items-baseline gap-1.5 sm:flex-none sm:basis-1/3">
          <span
            aria-hidden="true"
            className={`size-1.5 shrink-0 self-center rounded-full ${unread ? "bg-primary" : ""}`}
          />
          {unread && <span className="sr-only">Unread. </span>}
          <span className={`truncate ${unread ? "font-semibold" : ""}`} title={from}>
            {senderName(from)}
          </span>
        </span>
        <span className="order-last flex w-full min-w-0 items-baseline gap-1.5 pl-3 sm:order-none sm:w-auto sm:flex-1 sm:pl-0">
          {isNew && (
            <span className="shrink-0 rounded border border-primary px-1 text-xs text-primary">
              new
            </span>
          )}
          <span className={`truncate ${unread ? "font-medium" : ""}`}>{subjectText(subject)}</span>
        </span>
        <time
          dateTime={receivedAt}
          title={formatDateTime(receivedAt)}
          className="shrink-0 text-xs text-muted-foreground tabular-nums"
        >
          {formatShortTime(receivedAt)}
        </time>
      </button>
    </li>
  );
}

import type { Message } from "@inboxrove/api-types";
import { useId } from "react";
import { EnvelopeIcon } from "../components/icons.js";
import { formatDateTime, formatListTime } from "../format-time.js";
import { senderName, subjectText } from "./message-text.js";
import { StarButton } from "./StarButton.js";

/**
 * A row has one line when the list is wide. When it is narrow, the subject goes to a second line,
 * and only the color shows the account.
 */
const GRID =
  "grid grid-cols-[1rem_minmax(0,1fr)_auto] items-center gap-x-3 pr-3 pl-1 @2xl:grid-cols-[1rem_minmax(0,2fr)_minmax(0,2fr)_minmax(0,5fr)_8.5rem]";

export function MessageColumns() {
  return (
    <div
      aria-hidden="true"
      className={`${GRID} sticky top-0 z-10 hidden border-b border-border bg-background py-1 pl-8 text-xs text-muted-foreground @2xl:grid`}
    >
      <span className="col-start-2">Account</span>
      <span>Sender</span>
      <span>Subject</span>
      <span>Date/Time</span>
    </div>
  );
}

export function MessageRow({
  message,
  accountLabel,
  color,
  isSelected,
  onSelect,
  onStar,
}: {
  readonly message: Message;
  readonly accountLabel: string;
  /** The class for the text color of the account. */
  readonly color: string;
  readonly isSelected: boolean;
  readonly onSelect: (message: Message) => void;
  readonly onStar: (message: Message, isImportant: boolean) => void;
}) {
  const { from, subject, unread, isNew, receivedAt } = message;
  const subjectId = useId();
  return (
    <li
      className={`flex border-b border-border @2xl:border-transparent ${
        isSelected ? "bg-accent" : "hover:bg-background"
      }`}
    >
      <StarButton message={message} describedBy={subjectId} onChange={onStar} />
      <button
        type="button"
        aria-current={isSelected}
        onClick={() => onSelect(message)}
        className={`${GRID} min-w-0 flex-1 cursor-pointer py-1 text-left text-[0.8125rem] leading-snug @2xl:py-px ${color} ${
          unread ? "font-semibold" : ""
        }`}
      >
        <EnvelopeIcon isOpen={!unread} />
        {unread && <span className="sr-only">Unread. </span>}
        <span className="truncate @max-2xl:sr-only" title={accountLabel}>
          {accountLabel}
        </span>
        <span dir="auto" className="truncate text-left" title={from}>
          {senderName(from)}
        </span>
        <span className="flex min-w-0 items-baseline gap-1.5 @max-2xl:col-span-2 @max-2xl:col-start-2 @max-2xl:row-start-2">
          {isNew && (
            <span className="shrink-0 rounded border border-current px-1 text-[0.6875rem] leading-tight">
              new
            </span>
          )}
          <span id={subjectId} dir="auto" className="min-w-0 truncate text-left">
            {subjectText(subject)}
          </span>
        </span>
        <time
          dateTime={receivedAt}
          title={formatDateTime(receivedAt)}
          className="whitespace-nowrap tabular-nums"
        >
          {formatListTime(receivedAt)}
        </time>
      </button>
    </li>
  );
}

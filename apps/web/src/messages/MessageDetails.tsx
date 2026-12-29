import type { Account, Message } from "@inboxrove/api-types";
import { formatDateTime } from "../format-time.js";
import { subjectText } from "./message-text.js";

/** React shows each value as plain text. The sender controls these values, so keep it like this. */
export function MessageDetails({
  message,
  account,
}: {
  readonly message: Message;
  readonly account: Account | undefined;
}) {
  const { from, to, subject, receivedAt, dateIsFallback, unread, messageId, snippet } = message;
  const rows: readonly (readonly [name: string, value: string])[] = [
    ["From", from || "—"],
    ["Account", account?.label ?? "—"],
    ["To", to || "—"],
    [
      "Received",
      formatDateTime(receivedAt) +
        (dateIsFallback ? " (the message has no correct date, so this is the server time)" : ""),
    ],
    ["Message-ID", messageId ?? "—"],
    ["State", unread ? "Unread at the provider" : "Read at the provider"],
  ];
  return (
    <div className="@container">
      <section
        aria-label="Mail header"
        className="border-b-2 border-border bg-background px-3 py-2 text-sm"
      >
        <h2 dir="auto" className="mb-1 text-left text-base font-semibold wrap-anywhere">
          {subjectText(subject)}
        </h2>
        <dl className="grid gap-x-6 gap-y-0.5 @2xl:grid-cols-2">
          {rows.map(([name, value]) => (
            <div key={name} className="grid grid-cols-[5.5rem_minmax(0,1fr)]">
              <dt className="text-muted-foreground">{name}</dt>
              <dd className="wrap-anywhere">{value}</dd>
            </div>
          ))}
        </dl>
      </section>
      <section aria-label="Mail text" className="px-3 py-3">
        {snippet === null ? (
          <p className="text-sm text-muted-foreground">
            InboxRove cannot show the text of this message.
          </p>
        ) : (
          <p dir="auto" className="max-w-prose leading-relaxed whitespace-pre-wrap wrap-anywhere">
            {snippet}
          </p>
        )}
        <p className="mt-3 text-xs text-muted-foreground">
          InboxRove shows only the start of the text. To open a message here does not mark it as
          read at the provider.
        </p>
      </section>
    </div>
  );
}

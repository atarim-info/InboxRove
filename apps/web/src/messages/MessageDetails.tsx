import type { Account, Message } from "@inboxrove/api-types";
import type { ReactNode } from "react";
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
  const rows: readonly (readonly [name: string, value: ReactNode])[] = [
    ["Account", account?.label ?? "—"],
    ["From", from || "—"],
    ["To", to || "—"],
    ["Subject", subjectText(subject)],
    [
      "Received",
      formatDateTime(receivedAt) +
        (dateIsFallback ? " (the message has no correct date, so this is the server time)" : ""),
    ],
    ["State", unread ? "Unread at the provider" : "Read at the provider"],
    ["Message-ID", messageId ?? "—"],
    [
      "Text",
      <span key="text" className="whitespace-pre-wrap">
        {snippet ?? "InboxRove cannot show the text of this message."}
      </span>,
    ],
  ];
  return (
    <>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-sm">
        {rows.map(([name, value]) => (
          <div key={name} className="contents">
            <dt className="text-muted-foreground">{name}</dt>
            <dd className="min-w-0 wrap-anywhere">{value}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-3 text-xs text-muted-foreground">
        InboxRove shows only the start of the text. To open a message here does not mark it as read
        at the provider.
      </p>
    </>
  );
}

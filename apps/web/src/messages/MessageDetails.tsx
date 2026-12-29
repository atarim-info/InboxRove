import type { Account, Message } from "@inboxrove/api-types";
import { useId } from "react";
import type { ApiClient } from "../api/client.js";
import { Button } from "../components/controls.js";
import { formatDateTime } from "../format-time.js";
import { LinkedText } from "./LinkedText.js";
import { subjectText } from "./message-text.js";
import { StarButton } from "./StarButton.js";
import { useMessageText, type TextState } from "./use-message-text.js";

/** React shows each value as plain text. The sender controls these values, so keep it like this. */
export function MessageDetails({
  api,
  message,
  account,
  onStar,
}: {
  readonly api: ApiClient;
  readonly message: Message;
  readonly account: Account | undefined;
  readonly onStar: (message: Message, isImportant: boolean) => void;
}) {
  const { from, to, subject, receivedAt, dateIsFallback, unread, messageId } = message;
  const subjectId = useId();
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
        <div className="mb-1 flex items-start gap-1">
          <h2
            id={subjectId}
            dir="auto"
            className="min-w-0 flex-1 text-left text-base font-semibold wrap-anywhere"
          >
            {subjectText(subject)}
          </h2>
          <StarButton message={message} describedBy={subjectId} onChange={onStar} />
        </div>
        <dl className="grid gap-x-6 gap-y-0.5 @2xl:grid-cols-2">
          {rows.map(([name, value]) => (
            <div key={name} className="grid grid-cols-[5.5rem_minmax(0,1fr)]">
              <dt className="text-muted-foreground">{name}</dt>
              <dd className="wrap-anywhere">{value}</dd>
            </div>
          ))}
        </dl>
      </section>
      <MailText api={api} message={message} />
    </div>
  );
}

function MailText({ api, message }: { readonly api: ApiClient; readonly message: Message }) {
  const { state, retry } = useMessageText(api, message.id);
  // The start of the text is there already, so the owner can read during the wait.
  const text = state.status === "ready" ? state.text : (message.snippet ?? "");
  return (
    <section
      aria-label="Mail text"
      aria-busy={state.status === "loading"}
      className="px-3 py-3 text-sm"
    >
      {state.status === "failed" && (
        <div
          role="alert"
          className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border pb-2"
        >
          <p>{`${state.reason}${text ? " You see only the start of the text." : ""}`}</p>
          <Button onClick={retry}>Try again</Button>
        </div>
      )}
      {text !== "" && (
        <p
          dir="auto"
          className="max-w-prose text-base leading-relaxed whitespace-pre-wrap wrap-anywhere"
        >
          <LinkedText text={text} links={state.status === "ready" ? state.links : []} />
        </p>
      )}
      <p role="status" className="mt-3 text-xs text-muted-foreground">
        {noteFor(state, text)}
      </p>
    </section>
  );
}

function noteFor(state: TextState, text: string): string {
  if (state.status === "loading") return "Loading the full text…";
  if (state.status === "failed") return "";
  if (text === "") return "This message has no text that InboxRove can show.";
  const cut = state.isCut ? "The message is very long, so its end is missing. " : "";
  return `${cut}InboxRove shows no pictures and no attachments. To open a message here does not mark it as read at the provider.`;
}

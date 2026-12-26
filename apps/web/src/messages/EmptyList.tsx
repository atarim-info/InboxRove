import type { Account } from "@inboxrove/api-types";
import { Link } from "react-router";
import { Button, LINK_BUTTON_CLASS } from "../components/controls.js";
import type { MessageFilter } from "./load-messages.js";

/** Tells why the list has no messages, and what the owner can do. */
export function EmptyList({
  accounts,
  filter,
  onClear,
}: {
  /** The accounts that the filter includes. */
  readonly accounts: readonly Account[];
  readonly filter: MessageFilter;
  readonly onClear: () => void;
}) {
  if (accounts.length === 0) {
    return (
      <Note text="There are no accounts yet.">
        <Link to="/accounts/new" className={LINK_BUTTON_CLASS}>
          Add an account
        </Link>
      </Note>
    );
  }
  if (filter.search !== "" || filter.isUnreadOnly) {
    return (
      <Note
        text={
          filter.search === ""
            ? "There are no unread messages."
            : "No message agrees with the search. The search finds complete words only."
        }
      >
        <Button onClick={onClear}>Show all messages</Button>
      </Note>
    );
  }
  if (accounts.every(({ lastSuccessAt }) => lastSuccessAt === null)) {
    return <Note text="InboxRove did not complete a check yet. The messages come after it." />;
  }
  return <Note text={`There are no messages from the last ${accounts[0]?.coverage.days} days.`} />;
}

function Note({ text, children }: { readonly text: string; readonly children?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-3 p-4 text-sm text-muted-foreground">
      <p>{text}</p>
      {children}
    </div>
  );
}

import { Button } from "../components/controls.js";
import type { AccountCounts } from "./load-messages.js";

/** Tells how many messages are new, and lets the owner acknowledge them. */
export function NewMailBar({
  counts,
  isOneAccount,
  isSending,
  onAcknowledge,
}: {
  /** The accounts that the filter includes. */
  readonly counts: readonly AccountCounts[];
  readonly isOneAccount: boolean;
  readonly isSending: boolean;
  readonly onAcknowledge: () => void;
}) {
  const count = counts.reduce((sum, item) => sum + item.newCount, 0);
  if (count === 0) return null;
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-border px-3 py-1.5 text-sm">
      <span className="font-medium">{`${count} new`}</span>
      <Button disabled={isSending} onClick={onAcknowledge}>
        {`Acknowledge all new for ${isOneAccount ? "this account" : "all accounts"}`}
      </Button>
      <span className="text-xs text-muted-foreground">
        This covers all new mail, also messages that the list does not show. It changes nothing at
        the provider.
      </span>
    </div>
  );
}

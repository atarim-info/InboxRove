import type { Account } from "@inboxrove/api-types";

type Tone = "success" | "warning" | "error" | "muted";

const TONE_CLASSES: Record<Tone, string> = {
  success: "bg-success",
  warning: "bg-warning",
  error: "bg-error",
  muted: "bg-muted-foreground",
};

function describeState({ lifecycleState, health }: Account): { text: string; tone: Tone } {
  if (lifecycleState === "paused") return { text: "Paused", tone: "muted" };
  if (lifecycleState === "deleting") return { text: "Disconnecting", tone: "muted" };
  if (lifecycleState === "reauthorization_required") {
    return { text: "Sign in again", tone: "error" };
  }
  if (health.status === "failed") return { text: "Not working", tone: "error" };
  if (health.isStale) return { text: "Old data", tone: "warning" };
  if (health.status === "syncing") return { text: "Checking", tone: "muted" };
  return { text: "OK", tone: "success" };
}

export function MailboxList({ accounts }: { readonly accounts: readonly Account[] }) {
  if (accounts.length === 0) {
    return <p className="px-2 text-sm text-muted-foreground">There are no accounts yet.</p>;
  }
  return (
    <ul className="flex flex-col gap-1">
      {accounts.map((account) => {
        const { text, tone } = describeState(account);
        const kind = account.connectorKind === "imap" ? "IMAP" : "Gmail";
        return (
          <li key={account.id} className="flex items-baseline gap-2 rounded px-2 py-1">
            <span
              aria-hidden="true"
              className={`size-2 shrink-0 rounded-full ${TONE_CLASSES[tone]}`}
            />
            <div className="min-w-0">
              <div className="truncate text-sm font-medium" title={account.label}>
                {account.label}
              </div>
              <div className="text-xs text-muted-foreground">{`${kind} · ${text}`}</div>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

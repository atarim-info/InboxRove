import type { Account, HealthCode } from "@inboxrove/api-types";

export type Tone = "success" | "warning" | "error" | "muted";

export interface AccountState {
  /** A few words for the list. */
  readonly text: string;
  readonly tone: Tone;
  /** What happened, and what the owner can do. Null when there is nothing to do. */
  readonly help: string | null;
}

/** The type makes sure that each health code has a text. */
const HEALTH_HELP: Record<HealthCode, string> = {
  auth_failed:
    'The mail server refused the user name or the password. Select "New password", then enter a new app password. Your normal password usually does not work.',
  tls_failed:
    "The secure connection to the mail server failed. Check the server name and the port. If they are correct, the certificate of the server is not valid.",
  dns_failed:
    "The mail server was not found. Check the server name and the internet connection of the InboxRove server.",
  timeout: "The mail server did not answer in time. InboxRove tries again by itself.",
  rate_limited:
    "The provider asked InboxRove to wait. InboxRove tries again by itself at the time of the next check.",
  unavailable: "The mail server does not work now. InboxRove tries again by itself.",
  unsupported:
    "InboxRove cannot use this mail server. The server does not have a function that InboxRove needs.",
};

/** These texts are different for an account with the Google sign-in. */
const GOOGLE_HELP: Partial<Record<HealthCode, string>> = {
  auth_failed:
    'Google does not accept the sign-in any more, or InboxRove needs a new permission. Select "Sign in with Google". Leave the permission to view your mail on.',
  unsupported:
    "Google refused the request. Check that the Gmail API is on, that the client ID and the client secret are correct, and that your administrator permits InboxRove.",
};

/** Before the first complete check, the owner can also correct the user name. */
const FIRST_SIGN_IN_HELP =
  'The mail server refused the user name or the password. Select "Edit user name or password". Check the user name, or enter a new app password. Your normal password usually does not work.';

const SIGN_IN_HELP = 'Select "Sign in with Google" to start this account.';

const STALE_HELP =
  "The last complete check is more than 15 minutes ago, so new mail can be missing. Check that the InboxRove worker runs.";

/** True while the worker has this account, or will take it in some seconds. */
export function isCheckDue({ lifecycleState, nextDueAt }: Account, now = Date.now()): boolean {
  return lifecycleState === "active" && nextDueAt !== null && Date.parse(nextDueAt) <= now;
}

export function describeAccount(account: Account): AccountState {
  const { lifecycleState, health } = account;
  const isGoogle = account.connectorKind === "gmail";
  const refusedHelp =
    isGoogle || account.lastSuccessAt ? HEALTH_HELP.auth_failed : FIRST_SIGN_IN_HELP;
  const help =
    health.code &&
    ((isGoogle && GOOGLE_HELP[health.code]) ||
      (health.code === "auth_failed" ? refusedHelp : HEALTH_HELP[health.code]));
  if (lifecycleState === "paused") return { text: "Paused", tone: "muted", help: null };
  if (lifecycleState === "deleting") return { text: "Disconnecting", tone: "muted", help: null };
  if (lifecycleState === "reauthorization_required") {
    if (isGoogle && !health.code) {
      return { text: "Sign-in needed", tone: "warning", help: SIGN_IN_HELP };
    }
    return { text: "Sign-in refused", tone: "error", help: help ?? refusedHelp };
  }
  if (health.status === "failed") return { text: "Not working", tone: "error", help };
  if (health.isStale) return { text: "Old data", tone: "warning", help: STALE_HELP };
  if (health.status === "syncing") return { text: "First check", tone: "muted", help: null };
  return { text: "OK", tone: "success", help: null };
}

export const connectorName = ({ connectorKind }: Account): string =>
  connectorKind === "imap" ? "IMAP" : "Gmail";

export function nextCheckText(accounts: readonly Account[], now = Date.now()): string {
  if (accounts.some((account) => isCheckDue(account, now))) return "Checking now";
  const times = accounts.flatMap(({ lifecycleState, nextDueAt }) =>
    lifecycleState === "active" && nextDueAt !== null ? [Date.parse(nextDueAt)] : [],
  );
  if (times.length === 0) return "No check is planned";
  const minutes = Math.ceil((Math.min(...times) - now) / 60_000);
  return `${minutes} ${minutes === 1 ? "minute" : "minutes"} until the next check`;
}

import type { Account } from "@inboxrove/api-types";

/** Tailwind finds a class only as a complete word, so do not build these names. */
const COLORS = [
  "text-account-1",
  "text-account-2",
  "text-account-3",
  "text-account-4",
  "text-account-5",
  "text-account-6",
  "text-account-7",
  "text-account-8",
] as const;

/**
 * Returns the text color of each account ID. Give the accounts in the order of the API, not in the
 * order of the screen. Then an account keeps its color when the owner sorts the mailboxes.
 */
export const accountColors = (accounts: readonly Account[]): ReadonlyMap<string, string> =>
  new Map(accounts.map(({ id }, index) => [id, COLORS[index % COLORS.length] ?? COLORS[0]]));

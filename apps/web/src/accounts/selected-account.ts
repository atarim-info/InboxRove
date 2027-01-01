import type { Account } from "@inboxrove/api-types";
import { describeAccount } from "./account-state.js";

const KEY = "inboxrove.selected-account";

/**
 * The account that the owner selected in this tab. It stays after a reload, and after the way to
 * Google and back. Some privacy settings block the storage.
 */
export function readSelectedAccount(): string | null {
  try {
    return sessionStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function saveSelectedAccount(id: string): void {
  try {
    sessionStorage.setItem(KEY, id);
  } catch {
    // The selection is then correct only until the next reload.
  }
}

/** Without a selection, the owner sees the first account with a problem. */
export function firstToShow(accounts: readonly Account[]): Account | undefined {
  const hasTone = (tone: string) => accounts.find((item) => describeAccount(item).tone === tone);
  return hasTone("error") ?? hasTone("warning") ?? accounts[0];
}

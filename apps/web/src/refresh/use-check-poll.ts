import type { Account } from "@inboxrove/api-types";
import { useEffect } from "react";
import { isCheckDue } from "../accounts/account-state.js";

const CHECK_POLL_MS = 3_000;

/** While the worker checks an account, the owner waits for the result. So refresh more often. */
export function useCheckPoll(
  accounts: readonly Account[] | undefined,
  refreshNow: () => void,
): void {
  useEffect(() => {
    if (!accounts?.some((account) => isCheckDue(account))) return;
    const timer = setTimeout(refreshNow, CHECK_POLL_MS);
    return () => clearTimeout(timer);
  }, [accounts, refreshNow]);
}

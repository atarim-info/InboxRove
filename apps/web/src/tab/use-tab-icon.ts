import { useEffect, useState } from "react";
import type { ApiClient } from "../api/client.js";
import type { AccountCounts } from "../messages/load-messages.js";
import { showTabIcon } from "./tab-icon.js";

export const COUNT_INTERVAL_MS = 60_000;

/**
 * Shows the number of new messages of all accounts in the icon of the browser tab. The lists stop
 * their refresh when the tab is in the background, but this small request continues.
 * Returns a function for a page that knows a newer count.
 */
export function useTabIcon(
  api: ApiClient,
  isSignedIn: boolean,
): (counts: readonly AccountCounts[]) => void {
  const [counts, setCounts] = useState<readonly AccountCounts[]>([]);

  useEffect(() => {
    if (!isSignedIn) return;
    const controller = new AbortController();
    const load = () => {
      api.request("listMessages", { query: { limit: 1 }, signal: controller.signal }).then(
        ({ accounts }) => {
          if (!controller.signal.aborted) setCounts(accounts);
        },
        // The pages show the errors. The icon keeps the last count until the next request.
        () => undefined,
      );
    };
    load();
    const timer = setInterval(load, COUNT_INTERVAL_MS);
    return () => {
      controller.abort();
      clearInterval(timer);
      setCounts([]);
    };
  }, [api, isSignedIn]);

  const total = counts.reduce((sum, { newCount }) => sum + newCount, 0);
  useEffect(() => showTabIcon(total), [total]);

  return setCounts;
}

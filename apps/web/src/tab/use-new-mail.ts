import { useCallback, useEffect, useRef, useState } from "react";
import type { ApiClient } from "../api/client.js";
import type { AccountCounts } from "../messages/load-messages.js";
import { arrivalText, findArrivals, type Arrival } from "./arrivals.js";
import { showNotification } from "./desktop-notification.js";
import { showTabIcon } from "./tab-icon.js";

export const COUNT_INTERVAL_MS = 60_000;
/** The message list reports its counts each 30 seconds while the tab is visible. */
const REPORT_IS_RECENT_MS = 45_000;

export interface NewMailControl {
  /** For a page that knows the newest counts of all accounts. */
  readonly reportCounts: (counts: readonly AccountCounts[]) => void;
  /** For example "3 in Work, 1 in Home". Null when there is nothing to tell. */
  readonly notice: string | null;
  readonly closeNotice: () => void;
}

/**
 * Watches the new messages of all accounts while the owner is signed in. The icon of the browser
 * tab shows their number. When messages arrive, there is a notice for each mailbox. The lists stop
 * their refresh when the tab is in the background, but the small request here continues.
 */
export function useNewMail(api: ApiClient, isSignedIn: boolean): NewMailControl {
  const [total, setTotal] = useState(0);
  const [notice, setNotice] = useState<string | null>(null);
  /** Null before the first answer. Messages that are new at the start give no notice. */
  const last = useRef<{ readonly counts: readonly AccountCounts[]; readonly at: number } | null>(
    null,
  );

  const announce = useCallback(
    async (arrivals: readonly Arrival[], counts: readonly AccountCounts[]) => {
      const { accounts } = await api.request("listAccounts");
      const text = arrivalText(arrivals, new Map(accounts.map(({ id, label }) => [id, label])));
      // The session can end during the request.
      if (last.current === null) return;
      setNotice(text);
      // Each publication of an account has its own token, and all tabs get the same one.
      const tag = arrivals.map(
        ({ accountId }) => counts.find((item) => item.accountId === accountId)?.publicationToken,
      );
      showNotification(text, tag.join());
    },
    [api],
  );

  const reportCounts = useCallback(
    (counts: readonly AccountCounts[]) => {
      const arrivals = last.current ? findArrivals(last.current.counts, counts) : [];
      last.current = { counts, at: Date.now() };
      setTotal(counts.reduce((sum, { newCount }) => sum + newCount, 0));
      // Without the names, there is no notice. The icon and the lists still show the counts.
      if (arrivals.length > 0) announce(arrivals, counts).catch(() => undefined);
    },
    [announce],
  );

  useEffect(() => {
    if (!isSignedIn) return;
    const controller = new AbortController();
    const load = async () => {
      const before = last.current;
      if (before && Date.now() - before.at < REPORT_IS_RECENT_MS) return;
      const { accounts } = await api.request("listMessages", {
        query: { limit: 1 },
        signal: controller.signal,
      });
      // A page can report during the request. Its counts can be newer, for example after an
      // acknowledgement.
      if (!controller.signal.aborted && last.current === before) reportCounts(accounts);
    };
    // The pages show the errors. The icon keeps the last count until the next request.
    const loadQuietly = () => void load().catch(() => undefined);
    loadQuietly();
    const timer = setInterval(loadQuietly, COUNT_INTERVAL_MS);
    return () => {
      controller.abort();
      clearInterval(timer);
      last.current = null;
      setTotal(0);
      setNotice(null);
    };
  }, [api, isSignedIn, reportCounts]);

  useEffect(() => showTabIcon(total), [total]);

  return { reportCounts, notice, closeNotice: useCallback(() => setNotice(null), []) };
}

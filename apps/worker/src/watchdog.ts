import {
  closeStoppedAlert,
  findWatchedAccounts,
  openStoppedAlert,
  type DatabaseConnection,
  type WatchedAccount,
} from "@inboxrove/db";
import type { Notifier } from "@inboxrove/notify";
import type { Clock } from "./clock.js";

const CHECK_INTERVAL_MS = 60_000;
/** After a start, the worker first gets some time to check all accounts. */
const START_DELAY_MS = 10 * 60_000;
/** The alert server does not work, so wait longer. */
const RETRY_DELAY_MS = 10 * 60_000;

export interface WatchdogOptions {
  readonly db: DatabaseConnection["db"];
  readonly clock: Clock;
  readonly notifier: Notifier;
  /** Send an alert when an account has no complete check for this time. */
  readonly stoppedAfterMs: number;
  /** After an alert for an account, send no second one before the end of this time. */
  readonly quietMs: number;
  readonly onError: (error: unknown) => void;
}

/** Tells the owner when InboxRove cannot check an account any more, and when it can again. */
export async function runWatchdog(options: WatchdogOptions, stopping: AbortSignal): Promise<void> {
  const { clock, onError } = options;
  let delayMs = START_DELAY_MS;
  for (;;) {
    await clock.sleep(delayMs, stopping);
    if (stopping.aborted) return;
    try {
      await checkForStoppedAccounts(options);
      delayMs = CHECK_INTERVAL_MS;
    } catch (error) {
      onError(error);
      delayMs = RETRY_DELAY_MS;
    }
  }
}

async function checkForStoppedAccounts(options: WatchdogOptions): Promise<void> {
  const { db, clock, notifier, stoppedAfterMs, quietMs } = options;
  const now = clock.now();
  const accounts = await findWatchedAccounts(db);
  const idsOf = (list: readonly WatchedAccount[]) => list.map(({ id }) => id);

  const isWatched = ({ lifecycle_state }: WatchedAccount) => lifecycle_state !== "paused";
  const isStopped = (account: WatchedAccount) =>
    isWatched(account) && now.getTime() - lastProgress(account) > stoppedAfterMs;
  const isQuiet = ({ stopped_alert_at }: WatchedAccount) =>
    stopped_alert_at !== undefined && now.getTime() - stopped_alert_at.getTime() < quietMs;
  const open = accounts.filter((account) => account.is_stopped_alert_open);

  // The owner paused these accounts, so there is nothing to tell.
  const paused = open.filter((account) => !isWatched(account));
  if (paused.length > 0) await closeStoppedAlert(db, idsOf(paused));

  // Each alert goes first, and the database after it. If the alert fails, the next check repeats it.
  const recovered = open.filter((account) => isWatched(account) && !isStopped(account));
  if (recovered.length > 0) {
    await notifier.send({ type: "accounts_recovered", accountCount: recovered.length });
    await closeStoppedAlert(db, idsOf(recovered));
  }
  const stopped = accounts.filter(
    (account) => isStopped(account) && !account.is_stopped_alert_open && !isQuiet(account),
  );
  if (stopped.length > 0) {
    await notifier.send({ type: "accounts_stopped", accountCount: stopped.length });
    await openStoppedAlert(db, idsOf(stopped), now);
  }
}

/** A new account, or an account after a pause, gets the full time for its first check. */
function lastProgress({ created_at, resumed_at, last_success_at }: WatchedAccount): number {
  return Math.max(...[created_at, resumed_at, last_success_at].map((date) => date?.getTime() ?? 0));
}

import { ConnectorError, type HealthCode, type MailConnector } from "@inboxrove/connector-contract";
import {
  LeaseLostError,
  ScanReplacedError,
  recordSyncFailure,
  type AccountLease,
} from "@inboxrove/db";
import { retryDelayMs } from "./backoff.js";
import type { AccountJob } from "./scheduler.js";
import { syncAccount, type SyncOptions } from "./sync-account.js";

export interface AccountJobOptions extends Pick<
  SyncOptions,
  "connection" | "clock" | "atCrashPoint"
> {
  /** Makes the connector with the settings and the secret of the account. */
  readonly connectorFor: (lease: AccountLease) => Promise<MailConnector>;
  readonly random?: () => number;
  /** Runs after each complete pass. An error from it does not change the result of the pass. */
  readonly onPublished?: (lease: AccountLease) => Promise<void>;
  /** For the log. The error can be a `ConnectorError` or a defect of the program. */
  readonly onFailure: (lease: AccountLease, error: unknown) => void;
}

/** Makes the job for the scheduler: one pass, and a later retry if the pass fails. */
export function createAccountJob(options: AccountJobOptions): AccountJob {
  const { connection, connectorFor, clock, random, onFailure, onPublished, atCrashPoint } = options;
  return async (lease, signal) => {
    try {
      const connector = await connectorFor(lease);
      await syncAccount(
        { connection, connector, clock, ...(atCrashPoint && { atCrashPoint }) },
        lease,
        signal,
      );
      await onPublished?.(lease);
      return undefined;
    } catch (error) {
      if (signal.aborted || isLost(error)) return undefined;
      onFailure(lease, error);
      const now = clock.now();
      try {
        const count = await recordSyncFailure(connection.db, lease, toHealthCode(error), now);
        const retryAfterMs = error instanceof ConnectorError ? error.retryAfterMs : undefined;
        return { nextDueAt: new Date(now.getTime() + retryDelayMs(count, retryAfterMs, random)) };
      } catch (recordError) {
        if (isLost(recordError)) return undefined;
        throw recordError;
      }
    }
  };
}

/** The owner changed the account, or another worker has it now. This is no failure. */
function isLost(error: unknown): boolean {
  return error instanceof LeaseLostError || error instanceof ScanReplacedError;
}

export function toHealthCode(error: unknown): HealthCode {
  if (!(error instanceof ConnectorError)) return "unavailable";
  // The pass already tried a new baseline, so the source has a problem.
  if (error.code === "cursor_invalid" || error.code === "cancelled") return "unavailable";
  return error.code;
}

import { ConnectorError, type MailConnector } from "@inboxrove/connector-contract";
import {
  MESSAGE_LIMIT,
  StageFullError,
  WINDOW_DAYS,
  publishScan,
  readCheckpoint,
  stagePage,
  startScan,
  type AccountLease,
  type DatabaseConnection,
  type Publication,
  type SyncCheckpoint,
  type SyncScan,
} from "@inboxrove/db";
import type { Clock } from "./clock.js";

export interface SyncOptions {
  readonly connection: Pick<DatabaseConnection, "client" | "db">;
  readonly connector: MailConnector;
  readonly clock: Pick<Clock, "now">;
}

/**
 * Does one complete pass for one account: reads all pages into staging, then publishes them.
 * It continues a scan that an earlier job did not finish. The owner sees the old messages
 * until the publication.
 *
 * If the source does not accept the position any more, it starts a silent baseline one time.
 */
export async function syncAccount(
  options: SyncOptions,
  lease: AccountLease,
  signal: AbortSignal,
): Promise<Publication> {
  const { connection, connector, clock } = options;
  const cancel = (): void => void connector.closeOrCancel();
  signal.addEventListener("abort", cancel, { once: true });
  try {
    signal.throwIfAborted();
    const checkpoint = await readCheckpoint(connection.db, lease);
    let scan: SyncScan;
    try {
      const start = checkpoint?.scan ?? (await beginScan(options, lease, checkpoint));
      scan = await readPages(options, lease, start, signal);
    } catch (error) {
      if (!needsBaseline(error)) throw error;
      signal.throwIfAborted();
      scan = await readPages(options, lease, await beginScan(options, lease, null), signal);
    }
    signal.throwIfAborted();
    return await publishScan(connection, lease, scan, clock.now());
  } finally {
    signal.removeEventListener("abort", cancel);
    await connector.closeOrCancel();
  }
}

function needsBaseline(error: unknown): boolean {
  return (
    error instanceof StageFullError ||
    (error instanceof ConnectorError && error.code === "cursor_invalid")
  );
}

async function readPages(
  { connection, connector, clock }: SyncOptions,
  lease: AccountLease,
  start: SyncScan,
  signal: AbortSignal,
): Promise<SyncScan> {
  let scan = start;
  while (scan.request) {
    signal.throwIfAborted();
    const page = await connector.readPage(scan.request);
    scan = await stagePage(connection, lease, scan, page, clock.now());
  }
  return scan;
}

/** Without a committed cursor, the account needs a baseline. */
async function beginScan(
  { connection, connector, clock }: SyncOptions,
  lease: AccountLease,
  checkpoint: SyncCheckpoint | null,
): Promise<SyncScan> {
  if (checkpoint?.cursor) {
    const { cursor, sourceEpoch } = checkpoint;
    const request = { kind: "cursor", cursor } as const;
    return startScan(connection, lease, { mode: "incremental", sourceEpoch, request }, clock.now());
  }
  const session = await connector.beginBaseline({ days: WINDOW_DAYS }, MESSAGE_LIMIT);
  const { sourceEpoch } = session;
  const request = { kind: "baseline", session } as const;
  return startScan(connection, lease, { mode: "baseline", sourceEpoch, request }, clock.now());
}

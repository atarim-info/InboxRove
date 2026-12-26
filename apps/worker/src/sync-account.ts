import type { MailConnector } from "@inboxrove/connector-contract";
import {
  MESSAGE_LIMIT,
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
    let scan = checkpoint?.scan ?? (await beginScan(options, lease, checkpoint));
    while (scan.request) {
      signal.throwIfAborted();
      const page = await connector.readPage(scan.request);
      scan = await stagePage(connection, lease, scan, page, clock.now());
    }
    signal.throwIfAborted();
    return await publishScan(connection, lease, scan, clock.now());
  } finally {
    signal.removeEventListener("abort", cancel);
    await connector.closeOrCancel();
  }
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

import { randomUUID } from "node:crypto";
import {
  MAX_PAGE_ROWS,
  type MessageRow,
  type PageRequest,
  type SyncPage,
} from "@inboxrove/connector-contract";
import type { ClientSession, Db } from "mongodb";
import type { DatabaseConnection } from "./connection.js";
import { fenceAccount } from "./fence.js";
import type { AccountLease } from "./lease.js";
import { ownerCollection, type OwnedDoc } from "./owner-collection.js";
import { COLLECTIONS } from "./schema.js";
import { withDbTransaction } from "./transaction.js";

/** The most pages of one scan. With 100 rows in a page, this is 5,000 rows. */
export const MAX_STAGE_PAGES = 50;

export type SyncMode = "baseline" | "incremental";

/** One pass through the mailbox. Its pages stay in staging until the pass is complete. */
export interface SyncScan {
  readonly scanId: string;
  readonly mode: SyncMode;
  readonly sourceEpoch: string;
  readonly nextPageIndex: number;
  /** How to read the next page. It is null when all pages are here. It is sensitive. */
  readonly request: PageRequest | null;
  readonly completed: { readonly cursor: string; readonly truncated: boolean } | null;
}

export interface NewScan {
  readonly mode: SyncMode;
  readonly sourceEpoch: string;
  readonly request: PageRequest;
}

export interface SyncCheckpoint {
  /** The end of the last published pass, or null before the first one. It is sensitive. */
  readonly cursor: string | null;
  /** The epoch of the cursor. */
  readonly sourceEpoch: string;
  /** The scan that a worker can continue. */
  readonly scan: SyncScan | null;
}

export interface StagedPage {
  readonly upserts: readonly MessageRow[];
  readonly removals: readonly string[];
}

interface ScanDoc {
  readonly scan_id: string;
  readonly generation: number;
  readonly mode: SyncMode;
  readonly source_epoch: string;
  readonly next_page_index: number;
  readonly request: PageRequest | null;
  readonly completed: SyncScan["completed"];
}

interface SyncCheckpointDoc extends OwnedDoc {
  readonly account_id: string;
  /** The generation, mode and epoch of the last published pass. */
  readonly generation: number;
  readonly mode: SyncMode;
  readonly source_epoch: string;
  readonly cursor: string | null;
  readonly scan: ScanDoc | null;
}

interface SyncStageDoc extends OwnedDoc, StagedPage {
  readonly account_id: string;
  readonly generation: number;
  readonly scan_id: string;
  readonly page_index: number;
}

/** A newer scan replaced this one, or the page does not follow the last stored page. */
export class ScanReplacedError extends Error {
  constructor() {
    super("The page does not belong to the current position of the scan");
    this.name = "ScanReplacedError";
  }
}

/** The scan has too many pages. A new baseline is necessary. */
export class StageFullError extends Error {
  constructor() {
    super(`A scan can have ${MAX_STAGE_PAGES} pages at most`);
    this.name = "StageFullError";
  }
}

type Connection = Pick<DatabaseConnection, "client" | "db">;

const checkpoints = (db: Db, { ownerId }: AccountLease) =>
  ownerCollection<SyncCheckpointDoc>(db, COLLECTIONS.syncCheckpoint, ownerId);
const stages = (db: Db, { ownerId }: AccountLease) =>
  ownerCollection<SyncStageDoc>(db, COLLECTIONS.syncStage, ownerId);

const toDoc = (scan: SyncScan, generation: number): ScanDoc => ({
  scan_id: scan.scanId,
  generation,
  mode: scan.mode,
  source_epoch: scan.sourceEpoch,
  next_page_index: scan.nextPageIndex,
  request: scan.request,
  completed: scan.completed,
});

const toScan = (doc: ScanDoc): SyncScan => ({
  scanId: doc.scan_id,
  mode: doc.mode,
  sourceEpoch: doc.source_epoch,
  nextPageIndex: doc.next_page_index,
  request: doc.request,
  completed: doc.completed,
});

/** Returns null if the account never had a scan. A scan of an old generation is not returned. */
export async function readCheckpoint(
  db: Db,
  lease: AccountLease,
  session?: ClientSession,
): Promise<SyncCheckpoint | null> {
  const doc = await checkpoints(db, lease).findOne(
    { account_id: lease.accountId },
    { ...(session && { session }) },
  );
  if (!doc) return null;
  return {
    cursor: doc.cursor,
    sourceEpoch: doc.source_epoch,
    scan: doc.scan?.generation === lease.generation ? toScan(doc.scan) : null,
  };
}

/** Starts a scan. It removes the pages of the scan before it, but keeps the committed cursor. */
export async function startScan(
  { client, db }: Connection,
  lease: AccountLease,
  { mode, sourceEpoch, request }: NewScan,
  now: Date,
): Promise<SyncScan> {
  const scan: SyncScan = {
    scanId: randomUUID(),
    mode,
    sourceEpoch,
    nextPageIndex: 0,
    request,
    completed: null,
  };
  await withDbTransaction(client, async (session) => {
    await fenceAccount(db, session, lease, now);
    await stages(db, lease).deleteMany({ account_id: lease.accountId }, { session });
    await checkpoints(db, lease).updateOne(
      { account_id: lease.accountId },
      {
        $set: { scan: toDoc(scan, lease.generation) },
        $setOnInsert: {
          generation: lease.generation,
          mode,
          source_epoch: sourceEpoch,
          cursor: null,
        },
      },
      { upsert: true, session },
    );
  });
  return scan;
}

/**
 * Stores one page together with the position after it. The visible messages do not change.
 * Returns the scan with the new position.
 */
export async function stagePage(
  { client, db }: Connection,
  lease: AccountLease,
  scan: SyncScan,
  page: SyncPage,
  now: Date,
): Promise<SyncScan> {
  if (page.upserts.length + page.removals.length > MAX_PAGE_ROWS) {
    throw new RangeError(`A page can have ${MAX_PAGE_ROWS} rows at most`);
  }
  if (page.sourceEpoch !== scan.sourceEpoch || scan.completed) throw new ScanReplacedError();
  if (scan.nextPageIndex >= MAX_STAGE_PAGES) throw new StageFullError();

  const next: SyncScan = {
    ...scan,
    nextPageIndex: scan.nextPageIndex + 1,
    ...(page.completedCursor === undefined
      ? { request: { kind: "continuation", continuation: page.continuation }, completed: null }
      : {
          request: null,
          completed: { cursor: page.completedCursor, truncated: page.truncated },
        }),
  };
  await withDbTransaction(client, async (session) => {
    await fenceAccount(db, session, lease, now);
    const { matchedCount } = await checkpoints(db, lease).updateOne(
      {
        account_id: lease.accountId,
        "scan.scan_id": scan.scanId,
        "scan.generation": lease.generation,
        "scan.next_page_index": scan.nextPageIndex,
      },
      { $set: { scan: toDoc(next, lease.generation) } },
      { session },
    );
    if (matchedCount === 0) throw new ScanReplacedError();
    await stages(db, lease).insertOne(
      {
        account_id: lease.accountId,
        generation: lease.generation,
        scan_id: scan.scanId,
        page_index: scan.nextPageIndex,
        upserts: page.upserts,
        removals: page.removals,
      },
      { session },
    );
  });
  return next;
}

/** Returns the pages of the scan in the order in which the connector read them. */
export async function readStagedPages(
  db: Db,
  lease: AccountLease,
  { scanId }: SyncScan,
  session?: ClientSession,
): Promise<StagedPage[]> {
  const pages = await stages(db, lease)
    .find(
      { account_id: lease.accountId, generation: lease.generation, scan_id: scanId },
      { sort: { page_index: 1 }, ...(session && { session }) },
    )
    .toArray();
  return pages.map(({ upserts, removals }) => ({ upserts, removals }));
}

/**
 * Makes the end of the scan the committed cursor, and removes the staging data. The caller must
 * fence the account and publish the pages in the same transaction.
 */
export async function commitCursor(
  db: Db,
  session: ClientSession,
  lease: AccountLease,
  { mode, sourceEpoch }: SyncScan,
  cursor: string,
): Promise<void> {
  await stages(db, lease).deleteMany({ account_id: lease.accountId }, { session });
  await checkpoints(db, lease).updateOne(
    { account_id: lease.accountId },
    {
      $set: {
        generation: lease.generation,
        mode,
        source_epoch: sourceEpoch,
        cursor,
        scan: null,
      },
    },
    { session },
  );
}

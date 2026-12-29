import { randomUUID } from "node:crypto";
import type { MessageRow } from "@inboxrove/connector-contract";
import { Long, type ClientSession, type Db } from "mongodb";
import type { DatabaseConnection } from "./connection.js";
import { fenceAccount } from "./fence.js";
import type { AccountLease } from "./lease.js";
import type { MailAccountDoc, MailMessageDoc } from "./mail.js";
import { ownerCollection, type OwnedDoc } from "./owner-collection.js";
import { COLLECTIONS } from "./schema.js";
import {
  ScanReplacedError,
  commitCursor,
  readCheckpoint,
  readStagedPages,
  type StagedPage,
  type SyncScan,
} from "./stage.js";
import { withDbTransaction } from "./transaction.js";

/** InboxRove keeps the messages of this many days, and this many of each account at most. */
export const WINDOW_DAYS = 30;
export const MESSAGE_LIMIT = 1_000;

const DAY_MS = 86_400_000;

/** A small receipt. It stays when the message leaves the window, so that it is not new again. */
export interface MessageIdentityDoc extends OwnedDoc {
  readonly account_id: string;
  readonly source_epoch: string;
  readonly source_key: string;
  readonly first_observed_at: Date;
  readonly first_seen_sequence: Long;
  /** The time of the provider. It is missing when the provider gave no usable time. */
  readonly received_at?: Date;
  /** True when a baseline found the message. Then the delay says nothing. */
  readonly is_baseline?: boolean;
  /** The health code of the account before this pass, if the pass before it failed. */
  readonly problem_code?: string;
}

export interface Publication {
  readonly sequence: bigint;
  /** The messages that InboxRove never saw before. */
  readonly addedCount: number;
}

type Receipt = Pick<MessageIdentityDoc, "first_observed_at" | "first_seen_sequence">;

const messages = (db: Db, ownerId: string) =>
  ownerCollection<MailMessageDoc>(db, COLLECTIONS.mailMessage, ownerId);
const identities = (db: Db, ownerId: string) =>
  ownerCollection<MessageIdentityDoc>(db, COLLECTIONS.messageIdentity, ownerId);
const accounts = (db: Db, ownerId: string) =>
  ownerCollection<MailAccountDoc>(db, COLLECTIONS.mailAccount, ownerId);

/**
 * Makes the staged pages of a complete scan visible, in one transaction. The network work is
 * already done, so MongoDB can repeat the transaction without a new request to the provider.
 *
 * A baseline replaces all messages of the account and is silent: it acknowledges everything.
 */
export async function publishScan(
  { client, db }: Pick<DatabaseConnection, "client" | "db">,
  lease: AccountLease,
  scan: SyncScan,
  now: Date,
  /** For the fault tests: runs after the last write and before the commit. */
  beforeCommit?: () => Promise<void>,
): Promise<Publication> {
  const { completed } = scan;
  if (!completed) throw new Error("Only a complete scan can be published");
  const { accountId, ownerId } = lease;

  return withDbTransaction(client, async (session) => {
    await fenceAccount(db, session, lease, now);
    const account = await accounts(db, ownerId).findOne({ id: accountId }, { session });
    const current = (await readCheckpoint(db, lease, session))?.scan;
    if (!account || current?.scanId !== scan.scanId || !current.completed) {
      throw new ScanReplacedError();
    }
    const sequence = account.sync_sequence.add(Long.ONE);

    const pages = await readStagedPages(db, lease, scan, session);
    const { rows, removals } = mergePages(pages);
    const { receipts, addedCount } = await saveReceipts(
      db,
      session,
      lease,
      scan,
      [...rows.values()],
      { first_observed_at: now, first_seen_sequence: sequence },
      account.health_code ?? null,
    );

    const starred =
      scan.mode === "baseline" ? await findStarred(db, session, lease) : new Set<string>();
    if (scan.mode === "baseline") {
      await messages(db, ownerId).deleteMany(
        {
          account_id: accountId,
          $or: [
            { source_epoch: { $ne: scan.sourceEpoch } },
            { source_key: { $nin: [...rows.keys()] } },
          ],
        },
        { session },
      );
    } else if (removals.length > 0) {
      await messages(db, ownerId).deleteMany(
        { account_id: accountId, source_epoch: scan.sourceEpoch, source_key: { $in: removals } },
        { session },
      );
    }
    await messages(db, ownerId).updateEach(
      [...rows.values()].map((row) => {
        const receipt = receipts.get(row.sourceKey);
        if (!receipt) throw new Error("A message has no receipt");
        return messageUpdate(lease, scan.sourceEpoch, row, receipt, starred);
      }),
      { session, ordered: false },
    );
    const wasPruned = await pruneToWindow(db, session, lease, now);

    await commitCursor(db, session, lease, scan, completed.cursor);
    await accounts(db, ownerId).updateOne(
      { id: accountId },
      {
        $set: {
          sync_sequence: sequence,
          last_success_at: now,
          health_code: null,
          failure_count: 0,
          is_truncated: completed.truncated || wasPruned,
          ...(scan.mode === "baseline" && { ack_sequence: sequence }),
        },
      },
      { session },
    );
    await beforeCommit?.();
    return { sequence: sequence.toBigInt(), addedCount };
  });
}

/** Counts the messages that arrived after the last acknowledgement of the owner. */
export async function countNewMessages(
  db: Db,
  ownerId: string,
  accountId: string,
): Promise<number> {
  const account = await accounts(db, ownerId).findOne({ id: accountId });
  return account ? countNewMessagesOf(db, account) : 0;
}

export function countNewMessagesOf(db: Db, account: MailAccountDoc): Promise<number> {
  return messages(db, account.owner_id).countDocuments({
    account_id: account.id,
    first_seen_sequence: { $gt: account.ack_sequence },
  });
}

/** The pages are in order, so a later page wins. */
function mergePages(pages: readonly StagedPage[]) {
  const rows = new Map<string, MessageRow>();
  const removals = new Set<string>();
  for (const page of pages) {
    for (const row of page.upserts) {
      rows.set(row.sourceKey, row);
      removals.delete(row.sourceKey);
    }
    for (const key of page.removals) {
      rows.delete(key);
      removals.add(key);
    }
  }
  return { rows, removals: [...removals] };
}

/** Finds the receipt of each message, and makes the missing ones. */
async function saveReceipts(
  db: Db,
  session: ClientSession,
  { accountId, ownerId }: AccountLease,
  { sourceEpoch, mode }: SyncScan,
  rows: readonly MessageRow[],
  receipt: Receipt,
  problemCode: string | null,
) {
  const keys = rows.map(({ sourceKey }) => sourceKey);
  const existing = await identities(db, ownerId)
    .find(
      { account_id: accountId, source_epoch: sourceEpoch, source_key: { $in: keys } },
      { session },
    )
    .toArray();
  const receipts = new Map<string, Receipt>(existing.map((doc) => [doc.source_key, doc]));
  const missing = rows.filter(({ sourceKey }) => !receipts.has(sourceKey));
  for (const { sourceKey } of missing) receipts.set(sourceKey, receipt);
  await identities(db, ownerId).insertMany(
    missing.map((row) => ({
      account_id: accountId,
      source_epoch: sourceEpoch,
      source_key: row.sourceKey,
      ...receipt,
      ...(!row.dateIsFallback && { received_at: row.receivedAt }),
      is_baseline: mode === "baseline",
      ...(problemCode && { problem_code: problemCode }),
    })),
    { session },
  );
  return { receipts, addedCount: missing.length };
}

/**
 * The provider can give all messages new keys, for example after a change to the Google sign-in.
 * A baseline then makes new copies, and the Message-ID tells which of them had a star.
 */
async function findStarred(
  db: Db,
  session: ClientSession,
  { accountId, ownerId }: AccountLease,
): Promise<ReadonlySet<string>> {
  const found = await messages(db, ownerId)
    .find({ account_id: accountId, is_important: true }, { session, projection: { message_id: 1 } })
    .toArray();
  return new Set(found.flatMap(({ message_id: id }) => (id === undefined ? [] : [id])));
}

function messageUpdate(
  { accountId }: AccountLease,
  sourceEpoch: string,
  row: MessageRow,
  receipt: Receipt,
  starred: ReadonlySet<string>,
) {
  const optional = {
    snippet: row.snippet,
    message_id: row.messageId,
    external_url: row.externalUrl,
  };
  const entries = Object.entries(optional);
  const present = entries.filter(([, value]) => value !== undefined);
  const missing = entries.filter(([, value]) => value === undefined).map(([name]) => [name, ""]);
  return {
    filter: { account_id: accountId, source_epoch: sourceEpoch, source_key: row.sourceKey },
    update: {
      $set: {
        received_at: row.receivedAt,
        date_is_fallback: row.dateIsFallback,
        from: row.from,
        to: row.to,
        subject: row.subject,
        unread: row.unread,
        ...Object.fromEntries(present),
      },
      ...(missing.length > 0 && { $unset: Object.fromEntries(missing) }),
      $setOnInsert: {
        id: randomUUID(),
        first_observed_at: receipt.first_observed_at,
        first_seen_sequence: receipt.first_seen_sequence,
        // An update never changes the star. Only the owner does.
        ...(row.messageId !== undefined && starred.has(row.messageId) && { is_important: true }),
      },
    },
    upsert: true,
  };
}

/** Removes the messages that are too old or too many. Returns true if there were too many. */
async function pruneToWindow(
  db: Db,
  session: ClientSession,
  { accountId, ownerId }: AccountLease,
  now: Date,
): Promise<boolean> {
  const collection = messages(db, ownerId);
  const oldest = new Date(now.getTime() - WINDOW_DAYS * DAY_MS);
  await collection.deleteMany({ account_id: accountId, received_at: { $lt: oldest } }, { session });
  const excess = await collection
    .find(
      { account_id: accountId },
      {
        session,
        sort: { received_at: -1, id: -1 },
        skip: MESSAGE_LIMIT,
        projection: { id: 1 },
      },
    )
    .toArray();
  if (excess.length === 0) return false;
  await collection.deleteMany({ id: { $in: excess.map(({ id }) => id) } }, { session });
  return true;
}

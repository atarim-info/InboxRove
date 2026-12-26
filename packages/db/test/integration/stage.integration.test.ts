import process from "node:process";
import type { MessageRow, SyncPage } from "@inboxrove/connector-contract";
import { Long, MongoClient, type Db } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  COLLECTIONS,
  LeaseLostError,
  MAX_STAGE_PAGES,
  ScanReplacedError,
  StageFullError,
  claimDueAccount,
  commitCursor,
  migrateDatabase,
  readCheckpoint,
  readStagedPages,
  stagePage,
  startScan,
  withDbTransaction,
  type AccountLease,
  type SyncScan,
} from "../../src/index.js";

const mongoUri = process.env.MONGO_URI ?? "mongodb://127.0.0.1:27017/?replicaSet=rs0";
const NOW = new Date("2026-12-26T12:00:00.000Z");
const at = (seconds: number): Date => new Date(NOW.getTime() + seconds * 1_000);
const EPOCH = "epoch-1";

const row = (sourceKey: string): MessageRow => ({
  sourceKey,
  receivedAt: NOW,
  dateIsFallback: false,
  from: "sender@example.test",
  to: "owner@example.test",
  subject: `Subject ${sourceKey}`,
  unread: true,
});

/** Page `index` of a scan with 10 pages. */
const pageOf = (index: number, pageCount = 10): SyncPage => {
  const content = { upserts: [row(`key-${index}`)], removals: [], sourceEpoch: EPOCH };
  return index === pageCount - 1
    ? { ...content, completedCursor: "cursor-end", truncated: true }
    : { ...content, continuation: `after-${index}` };
};

describe("Staging", () => {
  let client: MongoClient;
  let db: Db;

  const claim = async (now = NOW): Promise<AccountLease> => {
    const lease = await claimDueAccount(db, now);
    if (!lease) throw new Error("No account was due");
    return lease;
  };
  const begin = (lease: AccountLease, now = NOW): Promise<SyncScan> =>
    startScan(
      { client, db },
      lease,
      {
        mode: "baseline",
        sourceEpoch: EPOCH,
        request: { kind: "baseline", session: { value: "begin", sourceEpoch: EPOCH } },
      },
      now,
    );
  const stagePages = async (
    lease: AccountLease,
    first: SyncScan,
    end: number,
    now = NOW,
  ): Promise<SyncScan> => {
    let scan = first;
    while (scan.nextPageIndex < end) {
      scan = await stagePage({ client, db }, lease, scan, pageOf(scan.nextPageIndex), now);
    }
    return scan;
  };
  const visible = async () => ({
    messages: await db.collection(COLLECTIONS.mailMessage).find().toArray(),
    identities: await db.collection(COLLECTIONS.messageIdentity).find().toArray(),
  });
  const stageCount = () => db.collection(COLLECTIONS.syncStage).countDocuments();

  beforeAll(async () => {
    client = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 5_000 });
    await client.connect();
    db = client.db("inboxrove_stage_test");
    await migrateDatabase(db);
  });
  beforeEach(async () => {
    for (const name of [
      COLLECTIONS.mailAccount,
      COLLECTIONS.mailMessage,
      COLLECTIONS.messageIdentity,
      COLLECTIONS.syncCheckpoint,
      COLLECTIONS.syncStage,
    ]) {
      await db.collection(name).deleteMany({});
    }
    await db.collection(COLLECTIONS.mailAccount).insertOne({
      id: "account",
      owner_id: "owner",
      connector_kind: "imap",
      label: "Test",
      lifecycle_state: "active",
      generation: 1,
      fence_revision: 0,
      sync_sequence: Long.ONE,
      ack_sequence: Long.ONE,
      next_due_at: NOW,
    });
    await db.collection(COLLECTIONS.mailMessage).insertOne({
      id: "old-message",
      owner_id: "owner",
      account_id: "account",
      source_epoch: EPOCH,
      source_key: "key-0",
      received_at: NOW,
      first_observed_at: NOW,
      from: "sender@example.test",
      to: "owner@example.test",
      subject: "The old subject",
      unread: false,
      first_seen_sequence: Long.ONE,
    });
  });
  afterAll(async () => {
    await db.dropDatabase();
    await client.close();
  });

  it("has no checkpoint before the first scan", async () => {
    expect(await readCheckpoint(db, await claim())).toBeNull();
  });

  it("continues with page 4 of 10 after a crash, and does not change the visible rows", async () => {
    const before = await visible();
    const firstLease = await claim();
    await stagePages(firstLease, await begin(firstLease), 3);
    expect(await visible()).toEqual(before);

    // The worker stops here without a release. Another worker gets the account later.
    const lease = await claim(at(120));
    const scan = (await readCheckpoint(db, lease))?.scan;
    if (!scan) throw new Error("The scan is missing");
    expect(scan).toMatchObject({
      nextPageIndex: 3,
      request: { kind: "continuation", continuation: "after-2" },
      completed: null,
    });

    const done = await stagePages(lease, scan, 10, at(121));
    expect(done).toMatchObject({
      nextPageIndex: 10,
      request: null,
      completed: { cursor: "cursor-end", truncated: true },
    });
    expect((await readCheckpoint(db, lease))?.scan).toEqual(done);
    const pages = await readStagedPages(db, lease, done);
    expect(pages.flatMap(({ upserts }) => upserts)).toEqual(
      Array.from({ length: 10 }, (_, index) => row(`key-${index}`)),
    );
    expect(await visible()).toEqual(before);
  });

  it("removes the pages of the old scan when a new scan starts", async () => {
    const lease = await claim();
    const old = await stagePages(lease, await begin(lease), 3);
    const scan = await begin(lease);

    expect(scan.scanId).not.toBe(old.scanId);
    expect(await stageCount()).toBe(0);
    await expect(stagePage({ client, db }, lease, old, pageOf(3), NOW)).rejects.toThrow(
      ScanReplacedError,
    );
    expect(await stageCount()).toBe(0);
  });

  it("does not store a page two times", async () => {
    const lease = await claim();
    const scan = await begin(lease);
    await stagePage({ client, db }, lease, scan, pageOf(0), NOW);
    await expect(stagePage({ client, db }, lease, scan, pageOf(0), NOW)).rejects.toThrow(
      ScanReplacedError,
    );
    expect(await stageCount()).toBe(1);
  });

  it("stores nothing after another worker took the account", async () => {
    const old = await claim();
    const scan = await begin(old);
    const lease = await claim(at(120));
    await expect(stagePage({ client, db }, old, scan, pageOf(0), at(121))).rejects.toThrow(
      LeaseLostError,
    );
    await expect(begin(old, at(121))).rejects.toThrow(LeaseLostError);
    expect(await stageCount()).toBe(0);
    expect((await readCheckpoint(db, lease))?.scan).toEqual(scan);
  });

  it.each([
    ["the lease expired", {}, at(120)],
    ["the account is paused", { lifecycle_state: "paused" }, NOW],
    ["the account has a new generation", { generation: 2 }, NOW],
  ])("stores nothing after %s", async (_name, fields, now) => {
    const lease = await claim();
    const scan = await begin(lease);
    await db
      .collection(COLLECTIONS.mailAccount)
      .updateOne({ id: "account" }, { $set: { label: "Changed", ...fields } });
    await expect(stagePage({ client, db }, lease, scan, pageOf(0), now)).rejects.toThrow(
      LeaseLostError,
    );
    expect(await stageCount()).toBe(0);
  });

  it("does not continue a scan of an old generation", async () => {
    const old = await claim();
    await stagePages(old, await begin(old), 3);
    await db
      .collection(COLLECTIONS.mailAccount)
      .updateOne({ id: "account" }, { $set: { generation: 2, lease_id: null } });
    expect((await readCheckpoint(db, await claim()))?.scan).toBeNull();
  });

  it("keeps the committed cursor when a new scan starts", async () => {
    const lease = await claim();
    await begin(lease);
    await db
      .collection(COLLECTIONS.syncCheckpoint)
      .updateOne({ account_id: "account" }, { $set: { cursor: "committed", mode: "incremental" } });
    await startScan(
      { client, db },
      lease,
      {
        mode: "baseline",
        sourceEpoch: "epoch-2",
        request: { kind: "baseline", session: { value: "begin", sourceEpoch: "epoch-2" } },
      },
      NOW,
    );
    expect(await readCheckpoint(db, lease)).toMatchObject({
      cursor: "committed",
      sourceEpoch: EPOCH,
      scan: { sourceEpoch: "epoch-2", mode: "baseline" },
    });
  });

  it("refuses a page that is too large, or of another epoch", async () => {
    const lease = await claim();
    const scan = await begin(lease);
    const large: SyncPage = {
      ...pageOf(0),
      upserts: Array.from({ length: 60 }, (_, index) => row(`key-${index}`)),
      removals: Array.from({ length: 41 }, (_, index) => `gone-${index}`),
    };
    await expect(stagePage({ client, db }, lease, scan, large, NOW)).rejects.toThrow(RangeError);
    await expect(
      stagePage({ client, db }, lease, scan, { ...pageOf(0), sourceEpoch: "epoch-2" }, NOW),
    ).rejects.toThrow(ScanReplacedError);
    expect(await stageCount()).toBe(0);
  });

  it("has a limit for the number of pages", async () => {
    const lease = await claim();
    let scan = await begin(lease);
    for (let index = 0; index < MAX_STAGE_PAGES; index += 1) {
      scan = await stagePage({ client, db }, lease, scan, pageOf(index, 1_000), NOW);
    }
    await expect(
      stagePage({ client, db }, lease, scan, pageOf(MAX_STAGE_PAGES, 1_000), NOW),
    ).rejects.toThrow(StageFullError);
    expect(await stageCount()).toBe(MAX_STAGE_PAGES);
  });

  it("commits the cursor in the transaction of the caller, and clears the staging data", async () => {
    const lease = await claim();
    const scan = await stagePages(lease, await begin(lease), 10);
    const failure = new Error("stop");
    await expect(
      withDbTransaction(client, async (session) => {
        await commitCursor(db, session, lease, scan, "cursor-end");
        throw failure;
      }),
    ).rejects.toBe(failure);
    expect(await stageCount()).toBe(10);

    await withDbTransaction(client, (session) =>
      commitCursor(db, session, lease, scan, "cursor-end"),
    );
    expect(await stageCount()).toBe(0);
    expect(await readCheckpoint(db, lease)).toEqual({
      cursor: "cursor-end",
      sourceEpoch: EPOCH,
      scan: null,
    });
  });
});

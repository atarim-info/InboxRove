import process from "node:process";
import type { MessageRow, SyncPage } from "@inboxrove/connector-contract";
import { Long, MongoClient, MongoServerError, type ClientSession, type Db } from "mongodb";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  COLLECTIONS,
  LeaseLostError,
  MESSAGE_LIMIT,
  ScanReplacedError,
  claimDueAccount,
  countNewMessages,
  markImportant,
  migrateDatabase,
  findArrivals,
  publishScan,
  recordSyncFailure,
  readCheckpoint,
  stagePage,
  startScan,
  type AccountLease,
  type Publication,
  type SyncMode,
  type SyncScan,
} from "../../src/index.js";

const mongoUri = process.env.MONGO_URI ?? "mongodb://127.0.0.1:27017/?replicaSet=rs0";
const NOW = new Date("2026-12-26T12:00:00.000Z");
const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;
const ago = (ms: number): Date => new Date(NOW.getTime() - ms);
const at = (seconds: number): Date => new Date(NOW.getTime() + seconds * 1_000);

const row = (sourceKey: string, fields: Partial<MessageRow> = {}): MessageRow => ({
  sourceKey,
  receivedAt: ago(MINUTE_MS),
  dateIsFallback: false,
  from: "sender@example.test",
  to: "owner@example.test",
  subject: `Subject ${sourceKey}`,
  unread: true,
  ...fields,
});

interface ScanContent {
  readonly upserts?: readonly MessageRow[];
  readonly removals?: readonly string[];
  readonly mode?: SyncMode;
  readonly epoch?: string;
  readonly truncated?: boolean;
}

describe("Publication", () => {
  let client: MongoClient;
  let db: Db;
  let lease: AccountLease;

  const stage = async (content: ScanContent, currentLease = lease): Promise<SyncScan> => {
    const { upserts = [], removals = [], mode = "incremental" } = content;
    const sourceEpoch = content.epoch ?? "1";
    let scan = await startScan(
      { client, db },
      currentLease,
      { mode, sourceEpoch, request: { kind: "cursor", cursor: "begin" } },
      NOW,
    );
    const pageCount = Math.max(1, Math.ceil(upserts.length / 50), Math.ceil(removals.length / 50));
    for (let index = 0; index < pageCount; index += 1) {
      const rows = {
        upserts: upserts.slice(index * 50, (index + 1) * 50),
        removals: removals.slice(index * 50, (index + 1) * 50),
        sourceEpoch,
      };
      const page: SyncPage =
        index === pageCount - 1
          ? { ...rows, completedCursor: "end", truncated: content.truncated ?? false }
          : { ...rows, continuation: "next" };
      scan = await stagePage({ client, db }, currentLease, scan, page, NOW);
    }
    return scan;
  };
  const publish = async (content: ScanContent, now = NOW): Promise<Publication> =>
    publishScan({ client, db }, lease, await stage(content), now);
  const baseline = (keys: readonly string[], epoch = "1") =>
    publish({ mode: "baseline", epoch, upserts: keys.map((key) => row(key)) });

  const messages = () =>
    db.collection(COLLECTIONS.mailMessage).find().sort({ source_key: 1 }).toArray();
  const keys = async () => (await messages()).map((doc) => doc.source_key as string);
  const message = (key: string) =>
    db.collection(COLLECTIONS.mailMessage).findOne({ source_key: key });
  const account = () =>
    db
      .collection(COLLECTIONS.mailAccount)
      .findOne({ id: "account" }, { promoteLongs: true, projection: { _id: 0 } });
  const newCount = () => countNewMessages(db, "owner", "account");
  const everything = async () => ({
    messages: await messages(),
    identities: await db.collection(COLLECTIONS.messageIdentity).find().toArray(),
    checkpoint: await db.collection(COLLECTIONS.syncCheckpoint).findOne({}),
    stages: await db.collection(COLLECTIONS.syncStage).find().toArray(),
  });

  beforeAll(async () => {
    client = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 5_000 });
    await client.connect();
    db = client.db("inboxrove_publish_test");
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
      sync_sequence: Long.ZERO,
      ack_sequence: Long.ZERO,
      next_due_at: NOW,
    });
    const claimed = await claimDueAccount(db, NOW);
    if (!claimed) throw new Error("No account was due");
    lease = claimed;
  });
  afterEach(() => vi.restoreAllMocks());
  afterAll(async () => {
    await db.dropDatabase();
    await client.close();
  });

  it("publishes a silent baseline", async () => {
    expect(await baseline(["1", "2"])).toEqual({ sequence: 1n, addedCount: 2 });
    expect(await keys()).toEqual(["1", "2"]);
    expect(await newCount()).toBe(0);
    expect(await account()).toMatchObject({
      sync_sequence: 1,
      ack_sequence: 1,
      last_success_at: NOW,
      is_truncated: false,
    });
    expect(await readCheckpoint(db, lease)).toEqual({
      cursor: "end",
      sourceEpoch: "1",
      scan: null,
    });
    expect(await db.collection(COLLECTIONS.syncStage).countDocuments()).toBe(0);
  });

  it("counts only the messages after the acknowledgement as new", async () => {
    await baseline(["1"]);
    expect(await publish({ upserts: [row("1"), row("2"), row("3")] })).toEqual({
      sequence: 2n,
      addedCount: 2,
    });
    expect(await newCount()).toBe(2);
    await publish({ upserts: [row("4")] });
    expect(await newCount()).toBe(3);

    await db
      .collection(COLLECTIONS.mailAccount)
      .updateOne({ id: "account" }, { $max: { ack_sequence: Long.fromNumber(2) } });
    expect(await newCount()).toBe(1);
    await publish({ removals: ["4"] });
    expect(await newCount()).toBe(0);
  });

  it("keeps the ID and the first sequence when a message changes", async () => {
    await baseline(["1"]);
    await publish({
      upserts: [row("2", { snippet: "Text", messageId: "<2@example.test>" })],
    });
    const before = await message("2");
    expect(before).toMatchObject({ snippet: "Text", message_id: "<2@example.test>" });
    expect(await publish({ upserts: [row("2", { unread: false })] })).toMatchObject({
      addedCount: 0,
    });
    const after = await message("2");
    expect(after).toMatchObject({ id: before?.id, unread: false });
    expect(after?.first_seen_sequence).toEqual(before?.first_seen_sequence);
    expect(after).not.toHaveProperty("snippet");
  });

  it("keeps the star of the owner when a message changes or gets a new key", async () => {
    const mail = (key: string) => row(key, { messageId: `<${key}@example.test>` });
    await publish({ mode: "baseline", upserts: [mail("1"), mail("2"), row("3")] });
    const star = async (key: string) => {
      const id = String((await message(key))?.id);
      expect(await markImportant(db, "owner", id, true)).toMatchObject({ is_important: true });
      expect(await markImportant(db, "other", id, false)).toBeNull();
    };
    await star("1");
    await star("3");
    await publish({ upserts: [row("1", { unread: false, messageId: "<1@example.test>" })] });
    expect(await message("1")).toMatchObject({ unread: false, is_important: true });

    // The other epoch has other keys for the same messages.
    const moved = [
      { ...mail("1"), sourceKey: "a" },
      { ...mail("2"), sourceKey: "b" },
      { ...row("3"), sourceKey: "c" },
    ];
    await publish({ mode: "baseline", epoch: "2", upserts: moved });
    expect((await messages()).map((doc) => [doc.source_key, doc.is_important])).toEqual([
      ["a", true],
      ["b", undefined],
      ["c", undefined],
    ]);
  });

  it("does not make a message new again when it comes back", async () => {
    await baseline(["1", "2"]);
    await publish({ removals: ["2"] });
    expect(await keys()).toEqual(["1"]);
    expect(await publish({ upserts: [row("2")] }, at(60))).toMatchObject({ addedCount: 0 });
    expect(await newCount()).toBe(0);
    expect(await message("2")).toMatchObject({ first_observed_at: NOW });
  });

  it("replaces the messages of an old epoch without new mail", async () => {
    await baseline(["1", "2"]);
    await baseline(["1", "7"], "2");
    expect((await messages()).map((doc) => [doc.source_epoch, doc.source_key])).toEqual([
      ["2", "1"],
      ["2", "7"],
    ]);
    expect(await newCount()).toBe(0);
  });

  it("removes messages that are not in a new baseline", async () => {
    await baseline(["1", "2", "3"]);
    await baseline(["2"]);
    expect(await keys()).toEqual(["2"]);
  });

  it("uses the last state if a message is in two pages", async () => {
    await baseline(["1"]);
    const upserts = Array.from({ length: 50 }, (_, index) => row(`a-${index}`));
    await publish({
      upserts: [...upserts, row("a-0", { unread: false })],
      removals: ["1"],
    });
    expect(await message("a-0")).toMatchObject({ unread: false });
    expect(await message("1")).toBeNull();
  });

  it("keeps the newest messages of the last 30 days", async () => {
    const upserts = Array.from({ length: MESSAGE_LIMIT + 20 }, (_, index) =>
      row(`key-${index}`, { receivedAt: ago((index + 1) * MINUTE_MS) }),
    );
    await publish({
      mode: "baseline",
      upserts: [...upserts, row("old", { receivedAt: ago(30 * DAY_MS + 1) })],
    });
    const stored = await keys();
    expect(stored).toHaveLength(MESSAGE_LIMIT);
    expect(stored).toContain(`key-${MESSAGE_LIMIT - 1}`);
    expect(stored).not.toContain(`key-${MESSAGE_LIMIT}`);
    expect(await account()).toMatchObject({ is_truncated: true });
    expect(await db.collection(COLLECTIONS.messageIdentity).countDocuments()).toBe(
      MESSAGE_LIMIT + 21,
    );
  });

  it("reports the truncation of the connector", async () => {
    await publish({ mode: "baseline", upserts: [row("1")], truncated: true });
    expect(await account()).toMatchObject({ is_truncated: true });
    await publish({ upserts: [row("1")] });
    expect(await account()).toMatchObject({ is_truncated: false });
  });

  it.each([
    ["another worker has the account", { lease_id: "other" }],
    ["the account is paused", { lifecycle_state: "paused" }],
    ["the account is reconnected", { generation: 2 }],
  ])("publishes nothing when %s", async (_name, fields) => {
    await baseline(["1"]);
    const scan = await stage({ upserts: [row("2")], removals: ["1"] });
    await db
      .collection(COLLECTIONS.mailAccount)
      .updateOne({ id: "account" }, { $set: { label: "Changed", ...fields } });
    const before = await everything();
    await expect(publishScan({ client, db }, lease, scan, NOW)).rejects.toThrow(LeaseLostError);
    expect(await everything()).toEqual(before);
    expect(await account()).toMatchObject({ sync_sequence: 1 });
  });

  it("publishes a scan only one time", async () => {
    const scan = await stage({ mode: "baseline", upserts: [row("1")] });
    await publishScan({ client, db }, lease, scan, NOW);
    await expect(publishScan({ client, db }, lease, scan, NOW)).rejects.toThrow(ScanReplacedError);
    expect(await account()).toMatchObject({ sync_sequence: 1 });
  });

  it("keeps an acknowledgement that comes at the same time", async () => {
    await baseline(["1"]);
    await publish({ upserts: [row("2")] });
    const scan = await stage({ upserts: [row("3")] });
    await Promise.all([
      publishScan({ client, db }, lease, scan, NOW),
      db
        .collection(COLLECTIONS.mailAccount)
        .updateOne({ id: "account" }, { $max: { ack_sequence: Long.fromNumber(2) } }),
    ]);
    expect(await account()).toMatchObject({ sync_sequence: 3, ack_sequence: 2 });
    expect(await newCount()).toBe(1);
  });

  it.each([
    ["before the commit", "TransientTransactionError", false],
    ["after the commit", "UnknownTransactionCommitResult", true],
  ])("repeats the transaction after an error %s", async (_name, label, commitFirst) => {
    await baseline(["1"]);
    const scan = await stage({ upserts: [row("2")] });
    const startSession = client.startSession.bind(client);
    let failures = 0;
    vi.spyOn(client, "startSession").mockImplementation((options) => {
      const session: ClientSession = startSession(options);
      const commit = session.commitTransaction.bind(session);
      session.commitTransaction = async (commitOptions) => {
        if (failures > 0) return commit(commitOptions);
        failures += 1;
        if (commitFirst) await commit(commitOptions);
        else await session.abortTransaction();
        throw new MongoServerError({ message: "injected", errorLabels: [label] });
      };
      return session;
    });

    expect(await publishScan({ client, db }, lease, scan, NOW)).toEqual({
      sequence: 2n,
      addedCount: 1,
    });
    expect(failures).toBe(1);
    expect(await keys()).toEqual(["1", "2"]);
    expect(await newCount()).toBe(1);
    expect(await account()).toMatchObject({ sync_sequence: 2 });
  });

  it("does not count the messages of another owner", async () => {
    await baseline(["1"]);
    await publish({ upserts: [row("2")] });
    expect(await countNewMessages(db, "other", "account")).toBe(0);
  });

  it("records the arrivals for the freshness report", async () => {
    const find = () => findArrivals(db, ago(DAY_MS), at(60));
    const arrival = { receivedAt: ago(MINUTE_MS), source: "unknown", problem: null };
    await baseline(["1"]);
    expect(await find()).toEqual([]);

    await publish(
      {
        upserts: [
          row("1"),
          row("2"),
          row("3", { dateIsFallback: true }),
          row("4", { receivedAt: ago(2 * DAY_MS) }),
        ],
      },
      at(30),
    );
    expect(await find()).toEqual([{ ...arrival, firstSeenAt: at(30) }]);

    // The next pass finds a message after a failed check. The older message leaves the Inbox.
    await recordSyncFailure(db, lease, "rate_limited", NOW);
    await publish({ upserts: [row("5")], removals: ["2"] }, at(40));
    await publish({ upserts: [row("6")] }, at(50));
    expect(await find()).toEqual([
      { ...arrival, firstSeenAt: at(30) },
      { ...arrival, firstSeenAt: at(40), problem: "rate_limited" },
      { ...arrival, firstSeenAt: at(50) },
    ]);
  });
});

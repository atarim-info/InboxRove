import process from "node:process";
import {
  COLLECTIONS,
  claimDueAccount,
  connectDatabase,
  countNewMessages,
  decodeInt64,
  migrateDatabase,
  releaseLease,
  type AccountLease,
  type DatabaseConnection,
} from "@inboxrove/db";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  ConnectionLimiter,
  DestinationPolicy,
  ImapConnector,
} from "../../../../packages/connector-imap/src/index.js";
import { ImapTestServer, type TestServerMail } from "../../../../packages/test-kit/src/index.js";
import { syncAccount } from "../../src/sync-account.js";

const mongoUri = process.env.MONGO_URI ?? "mongodb://127.0.0.1:27017/?replicaSet=rs0";
const USER = "owner@example.test";
const PASSWORD = "fake-sync-password";
const MINUTE_MS = 60_000;

/** The first message is the oldest. */
const mails = (count: number, prefix: string): TestServerMail[] =>
  Array.from({ length: count }, (_, index) => {
    const receivedAt = new Date(Date.now() - (count - index) * MINUTE_MS);
    return {
      headers: [
        "From: Sender <sender@example.test>",
        `To: ${USER}`,
        `Subject: ${prefix} ${index}`,
        `Date: ${receivedAt.toUTCString().replace("GMT", "+0000")}`,
      ].join("\r\n"),
      body: `Body of ${prefix} ${index}`,
      receivedAt,
      unread: true,
    };
  });

describe("syncAccount with a mail server and a database", () => {
  let connection: DatabaseConnection;
  let server: ImapTestServer;

  const connector = () =>
    new ImapConnector({
      accountId: "account",
      host: "127.0.0.1",
      port: server.port,
      user: USER,
      password: PASSWORD,
      security: "plaintext-for-tests",
      timeoutMs: 5_000,
      maxConnections: 1,
      limiter: new ConnectionLimiter(),
      destinations: new DestinationPolicy({
        allowedHosts: ["127.0.0.1"],
        allowLoopbackForTests: true,
      }),
    });
  const clock = { now: () => new Date() };
  const claim = async (): Promise<AccountLease> => {
    const lease = await claimDueAccount(connection.db, clock.now());
    if (!lease) throw new Error("No account was due");
    return lease;
  };
  const sync = async (signal = new AbortController().signal) => {
    const lease = await claim();
    try {
      return await syncAccount({ connection, connector: connector(), clock }, lease, signal);
    } finally {
      await releaseLease(connection.db, lease, new Date(0));
    }
  };
  const subjects = async () =>
    (
      await connection.db
        .collection(COLLECTIONS.mailMessage)
        .find()
        .sort({ received_at: 1 })
        .toArray()
    ).map((doc) => doc.subject as string);
  const account = () =>
    connection.db.collection(COLLECTIONS.mailAccount).findOne({ id: "account" });
  const newCount = () => countNewMessages(connection.db, "owner", "account");

  beforeAll(async () => {
    connection = await connectDatabase(mongoUri, "inboxrove_sync_test");
    await connection.db.dropDatabase();
    await migrateDatabase(connection.db);
  });
  beforeEach(async () => {
    server = await ImapTestServer.start({ user: USER, password: PASSWORD });
    for (const name of [
      COLLECTIONS.mailAccount,
      COLLECTIONS.mailMessage,
      COLLECTIONS.messageIdentity,
      COLLECTIONS.syncCheckpoint,
      COLLECTIONS.syncStage,
    ]) {
      await connection.db.collection(name).deleteMany({});
    }
    await connection.db.collection(COLLECTIONS.mailAccount).insertOne({
      id: "account",
      owner_id: "owner",
      connector_kind: "imap",
      label: "Test",
      lifecycle_state: "active",
      generation: 1,
      fence_revision: 0,
      sync_sequence: decodeInt64("0"),
      ack_sequence: decodeInt64("0"),
      next_due_at: new Date(0),
    });
  });
  afterEach(() => server.close());
  afterAll(async () => {
    await connection.db.dropDatabase();
    await connection.close();
  });

  it("keeps the newest 1,000 of 1,500 messages, with one sign-in and no new mail", async () => {
    server.deliver(mails(1_500, "first"));
    await sync();

    const stored = await subjects();
    expect(stored).toHaveLength(1_000);
    expect(stored[0]).toBe("first 500");
    expect(stored.at(-1)).toBe("first 1499");
    expect(await account()).toMatchObject({ is_truncated: true });
    expect(await newCount()).toBe(0);
    expect(server.signInCount).toBe(1);
  });

  it("includes the messages that arrive during the baseline", async () => {
    server.deliver(mails(250, "before"));
    let fetchCount = 0;
    server.beforeCommand = (command) => {
      if (!command.startsWith("UID FETCH")) return;
      fetchCount += 1;
      if (fetchCount === 2) server.deliver(mails(3, "during"));
    };
    await sync();

    expect(await subjects()).toHaveLength(253);
    expect(await newCount()).toBe(0);
  });

  it("continues a baseline after a crash", async () => {
    server.deliver(mails(350, "mail"));
    const stop = new AbortController();
    let fetchCount = 0;
    server.beforeCommand = (command) => {
      if (command.startsWith("UID FETCH")) fetchCount += 1;
      if (fetchCount === 3) stop.abort();
    };
    await expect(sync(stop.signal)).rejects.toThrow();
    expect(await subjects()).toEqual([]);

    server.trace.length = 0;
    await sync();
    expect(await subjects()).toHaveLength(350);
    // Two pages are in staging already, so only two pages remain.
    expect(server.trace.filter((line) => line.startsWith("UID FETCH"))).toHaveLength(2);
    expect(await newCount()).toBe(0);
  });

  it("shows a message as new when it arrives after the baseline", async () => {
    server.deliver(mails(3, "before"));
    await sync();
    server.deliver(mails(1, "after"));
    expect(await sync()).toMatchObject({ addedCount: 1 });
    expect(await newCount()).toBe(1);
  });

  it("follows changes, removals and a new epoch", async () => {
    const uids = server.deliver(mails(5, "mail"));
    await sync();
    server.setUnread(uids[0] as number, false);
    server.remove(uids[1] as number);
    await sync();
    const messages = connection.db.collection(COLLECTIONS.mailMessage);
    expect(await subjects()).toEqual(["mail 0", "mail 2", "mail 3", "mail 4"]);
    expect(await messages.findOne({ subject: "mail 0" })).toMatchObject({ unread: false });

    server.startNewEpoch();
    server.deliver(mails(1, "later"));
    await sync();
    expect(await subjects()).toHaveLength(5);
    expect(await messages.distinct("source_epoch")).toEqual(["2"]);
    expect(await newCount()).toBe(0);
  });

  it("starts a new baseline when the epoch changes during a pass", async () => {
    server.deliver(mails(250, "mail"));
    const stop = new AbortController();
    server.beforeCommand = (command) => {
      if (command.startsWith("UID FETCH")) stop.abort();
    };
    await expect(sync(stop.signal)).rejects.toThrow();
    server.beforeCommand = undefined;
    server.startNewEpoch();
    await sync();
    expect(await subjects()).toHaveLength(250);
    expect(await connection.db.collection(COLLECTIONS.messageIdentity).countDocuments()).toBe(250);
  });

  it("starts a new baseline when a pass has too many pages", async () => {
    server.deliver(mails(3, "mail"));
    await sync();
    let calls = 0;
    const endless = connector();
    const readPage = endless.readPage.bind(endless);
    endless.readPage = async (request) => {
      calls += 1;
      if (calls > 51) return readPage(request);
      return { upserts: [], removals: [], sourceEpoch: "1", continuation: "again" };
    };
    const lease = await claim();
    await syncAccount(
      { connection, connector: endless, clock },
      lease,
      new AbortController().signal,
    );
    expect(await subjects()).toHaveLength(3);
  });

  it("closes the connection at the end and after an error", async () => {
    server.deliver(mails(3, "mail"));
    await sync();
    await expect.poll(() => server.openConnections).toBe(0);
  });
});

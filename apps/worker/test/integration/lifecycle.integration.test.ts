import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { ConnectorError, type MailConnector } from "@inboxrove/connector-contract";
import { FakeMailbox, type TestMail } from "@inboxrove/connector-contract/testing";
import {
  COLLECTIONS,
  LeaseLostError,
  claimDueAccount,
  connectDatabase,
  countNewMessages,
  decodeInt64,
  disconnectAccount,
  findAccount,
  finishDisconnects,
  migrateDatabase,
  pauseAccount,
  publishScan,
  recordSyncFailure,
  releaseLease,
  resumeAccount,
  saveCredential,
  stagePage,
  startScan,
  type AccountLease,
  type DatabaseConnection,
} from "@inboxrove/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createAccountJob } from "../../src/account-job.js";
import { syncAccount } from "../../src/sync-account.js";

const mongoUri = process.env.MONGO_URI ?? "mongodb://127.0.0.1:27017/?replicaSet=rs0";
const CREDENTIAL = { keyVersion: 1, nonce: "nonce", ciphertext: "ciphertext" };
const NEVER = new AbortController().signal;
const clock = { now: () => new Date() };

const ACCOUNT_DATA = [
  COLLECTIONS.mailCredential,
  COLLECTIONS.mailMessage,
  COLLECTIONS.messageIdentity,
  COLLECTIONS.syncCheckpoint,
  COLLECTIONS.syncStage,
];

const mails = (count: number): TestMail[] =>
  Array.from({ length: count }, (_, index) => ({
    headers: `From: sender@example.test\r\nTo: owner@example.test\r\nSubject: Mail ${index}`,
    body: "Text",
    receivedAt: new Date(),
    unread: true,
  }));

describe("The lifecycle of an account during a sync", () => {
  let connection: DatabaseConnection;
  let directory: string;
  let ledgerPath: string;
  let mailbox: FakeMailbox;

  const addAccount = (id: string) =>
    connection.db.collection(COLLECTIONS.mailAccount).insertOne({
      id,
      owner_id: "owner",
      connector_kind: "imap",
      label: id,
      lifecycle_state: "active",
      generation: 1,
      fence_revision: 0,
      sync_sequence: decodeInt64("0"),
      ack_sequence: decodeInt64("0"),
      next_due_at: new Date(0),
    });
  const account = async (id = "account") => {
    const doc = await findAccount(connection.db, "owner", id);
    if (!doc) throw new Error("The account is missing");
    return doc;
  };
  const claim = async (): Promise<AccountLease> => {
    const lease = await claimDueAccount(connection.db, clock.now());
    if (!lease) throw new Error("No account was due");
    return lease;
  };
  const sync = async (connector: MailConnector = mailbox.connect()) => {
    const lease = await claim();
    await syncAccount({ connection, connector, clock }, lease, NEVER);
    await releaseLease(connection.db, lease, new Date(0));
  };
  /** A connector that runs `action` while it reads the first page. */
  const during = (action: () => Promise<unknown>): MailConnector => {
    const connector = mailbox.connect();
    const readPage = connector.readPage.bind(connector);
    let isFirst = true;
    connector.readPage = async (request) => {
      if (isFirst) await action();
      isFirst = false;
      return readPage(request);
    };
    return connector;
  };
  const rowsOf = async (id: string) => {
    const counts = await Promise.all([
      connection.db.collection(COLLECTIONS.mailAccount).countDocuments({ id }),
      ...ACCOUNT_DATA.map((name) =>
        connection.db.collection(name).countDocuments({ account_id: id }),
      ),
    ]);
    return counts.reduce((sum, count) => sum + count, 0);
  };
  const disconnect = (id = "account", owner = "owner") =>
    disconnectAccount(connection, ledgerPath, owner, id);

  beforeAll(async () => {
    connection = await connectDatabase(mongoUri, "inboxrove_lifecycle_test");
    directory = mkdtempSync(join(tmpdir(), "inboxrove-lifecycle-"));
    await connection.db.dropDatabase();
    await migrateDatabase(connection.db);
  });
  beforeEach(async () => {
    for (const name of [COLLECTIONS.mailAccount, COLLECTIONS.deletionLedger, ...ACCOUNT_DATA]) {
      await connection.db.collection(name).deleteMany({});
    }
    ledgerPath = join(mkdtempSync(join(directory, "case-")), "ledger.json");
    mailbox = new FakeMailbox();
    await mailbox.deliver(mails(3));
    await addAccount("account");
    await saveCredential(connection, "owner", "account", CREDENTIAL);
  });
  afterAll(async () => {
    await connection.db.dropDatabase();
    await connection.close();
    rmSync(directory, { recursive: true, force: true });
  });

  it("blocks the late commit when the owner pauses during the network work", async () => {
    await sync();
    await mailbox.deliver(mails(1));
    const { generation } = await account();
    const pause = () => pauseAccount(connection.db, "owner", "account", generation);
    await expect(sync(during(pause))).rejects.toThrow(LeaseLostError);

    expect(await account()).toMatchObject({ lifecycle_state: "paused", generation: 2 });
    expect(await connection.db.collection(COLLECTIONS.mailMessage).countDocuments()).toBe(3);
    expect(await claimDueAccount(connection.db, clock.now())).toBeNull();
  });

  it("does not call a pause a failure, also if the network fails after it", async () => {
    const connector = mailbox.connect();
    connector.beginBaseline = async () => {
      await pauseAccount(connection.db, "owner", "account", 1);
      throw new ConnectorError("auth_failed");
    };
    const job = createAccountJob({
      connection,
      connectorFor: async () => connector,
      clock,
      onFailure: () => undefined,
    });
    expect(await job(await claim(), NEVER)).toBeUndefined();
    expect(await account()).toMatchObject({ lifecycle_state: "paused" });
    expect(await account()).not.toHaveProperty("health_code");
  });

  it("continues at the old position after a resume, so new mail is new", async () => {
    await sync();
    await pauseAccount(connection.db, "owner", "account", 1);
    await mailbox.deliver(mails(2));
    expect(await resumeAccount(connection.db, "owner", "account", 2, new Date(0))).toMatchObject({
      status: "ok",
      account: { lifecycle_state: "active", generation: 3 },
    });
    await sync();
    expect(await countNewMessages(connection.db, "owner", "account")).toBe(2);
  });

  it("refuses an old generation, and changes nothing if the state is already correct", async () => {
    const { db } = connection;
    expect(await resumeAccount(db, "owner", "account", 1, new Date(0))).toMatchObject({
      status: "ok",
      account: { generation: 1 },
    });
    await pauseAccount(db, "owner", "account", 1);
    const stale = { status: "stale_generation" };
    expect(await pauseAccount(db, "owner", "account", 1)).toEqual(stale);
    expect(await resumeAccount(db, "owner", "account", 1, new Date(0))).toEqual(stale);
    const notFound = { status: "not_found" };
    expect(await pauseAccount(db, "other", "account", 2)).toEqual(notFound);
    expect(await pauseAccount(db, "owner", "missing", 1)).toEqual(notFound);
  });

  it("deletes all data of the account, and nothing of another account", async () => {
    await sync();
    await addAccount("second");
    await saveCredential(connection, "owner", "second", CREDENTIAL);
    await sync();
    const before = await rowsOf("second");

    expect(await disconnect()).toBe(true);
    expect(await rowsOf("account")).toBe(0);
    expect(await rowsOf("second")).toBe(before);
    expect(JSON.parse(readFileSync(ledgerPath, "utf8"))).toMatchObject({
      entries: [{ accountId: "account", ownerId: "owner" }],
    });
    expect(
      await connection.db.collection(COLLECTIONS.deletionLedger).distinct("account_id"),
    ).toEqual(["account"]);
    // To repeat the request is safe.
    expect(await disconnect()).toBe(true);
    expect(await disconnect("account", "other")).toBe(false);
    expect(await disconnect("missing")).toBe(false);
  });

  it("does not delete the account of another owner", async () => {
    await sync();
    const before = await rowsOf("account");
    expect(await disconnect("account", "other")).toBe(false);
    expect(await rowsOf("account")).toBe(before);
  });

  it("leaves no rows when the disconnect comes during the publication", async () => {
    const results: string[] = [];
    for (let round = 0; round < 20; round += 1) {
      const id = `race-${round}`;
      await addAccount(id);
      await connection.db
        .collection(COLLECTIONS.mailAccount)
        .updateMany({ id: { $ne: id } }, { $set: { next_due_at: null } });
      const lease = await claim();
      const request = { kind: "cursor", cursor: "begin" } as const;
      const scan = await startScan(
        connection,
        lease,
        { mode: "baseline", sourceEpoch: "1", request },
        clock.now(),
      );
      const page = await stagePage(
        connection,
        lease,
        scan,
        {
          upserts: mails(50).map((mail, index) => ({
            sourceKey: String(index),
            receivedAt: mail.receivedAt,
            dateIsFallback: false,
            from: "",
            to: "",
            subject: "",
            unread: true,
          })),
          removals: [],
          sourceEpoch: "1",
          completedCursor: "end",
          truncated: false,
        },
        clock.now(),
      );
      const publish = publishScan(connection, lease, page, clock.now()).then(
        () => results.push("published"),
        (error: unknown) => {
          expect(error).toBeInstanceOf(LeaseLostError);
          results.push("stopped");
        },
      );
      await new Promise((resolve) => setTimeout(resolve, round));
      await Promise.all([publish, disconnect(id)]);
      expect(await rowsOf(id), id).toBe(0);
    }
    expect(results).toHaveLength(20);
  });

  it("does not let an old worker write to a deleted account", async () => {
    const lease = await claim();
    const start = {
      mode: "baseline",
      sourceEpoch: "1",
      request: { kind: "cursor", cursor: "begin" },
    } as const;
    const scan = await startScan(connection, lease, start, clock.now());
    await disconnect();

    const page = {
      upserts: [],
      removals: [],
      sourceEpoch: "1",
      completedCursor: "end",
      truncated: false,
    };
    const complete = { ...scan, request: null, completed: { cursor: "end", truncated: false } };
    for (const write of [
      () => startScan(connection, lease, start, clock.now()),
      () => stagePage(connection, lease, scan, page, clock.now()),
      () => publishScan(connection, lease, complete, clock.now()),
      () => recordSyncFailure(connection.db, lease, "timeout", clock.now()),
    ]) {
      await expect(write()).rejects.toThrow(LeaseLostError);
    }
    expect(await saveCredential(connection, "owner", "account", CREDENTIAL)).toBe(false);
    await releaseLease(connection.db, lease, new Date(0));
    expect(await rowsOf("account")).toBe(0);
  });

  it("removes the password first, and completes a stopped disconnect later", async () => {
    await sync();
    // The ledger file is damaged, so the disconnect cannot complete.
    writeFileSync(ledgerPath, "not JSON");
    await expect(disconnect()).rejects.toThrow();
    expect(await account()).toMatchObject({ lifecycle_state: "deleting" });
    expect(await connection.db.collection(COLLECTIONS.mailCredential).countDocuments()).toBe(0);
    expect(await pauseAccount(connection.db, "owner", "account", 2)).toEqual({
      status: "not_found",
    });

    rmSync(ledgerPath);
    expect(await finishDisconnects(connection, ledgerPath)).toBe(1);
    expect(await rowsOf("account")).toBe(0);
    expect(await finishDisconnects(connection, ledgerPath)).toBe(0);
  });
});

import process from "node:process";
import { ConnectorError, type HealthCode, type MailConnector } from "@inboxrove/connector-contract";
import { FakeMailbox, type TestMail } from "@inboxrove/connector-contract/testing";
import {
  COLLECTIONS,
  claimDueAccount,
  connectDatabase,
  decodeInt64,
  describeHealth,
  findAccount,
  migrateDatabase,
  releaseLease,
  type DatabaseConnection,
} from "@inboxrove/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createAccountJob } from "../../src/account-job.js";

const mongoUri = process.env.MONGO_URI ?? "mongodb://127.0.0.1:27017/?replicaSet=rs0";
const SECOND = 1_000;
const MINUTE = 60 * SECOND;

const mail = (label: string): TestMail => ({
  headers: `From: sender@example.test\r\nTo: owner@example.test\r\nSubject: ${label}`,
  body: "Text",
  receivedAt: new Date(),
  unread: true,
});

describe("The job of an account", () => {
  let connection: DatabaseConnection;
  let time: number;
  /** The start times of each account, in seconds. */
  let starts: Map<string, number[]>;
  let mailboxes: Map<string, FakeMailbox>;
  /** The error that the connector of an account gives. */
  let failures: Map<string, { code: HealthCode; retryAfterMs?: number }>;
  let reports: { accountId: string; error: unknown }[];
  let begin: number;

  const clock = { now: () => new Date(time) };
  const connectorFor = async ({ accountId }: { accountId: string }): Promise<MailConnector> => {
    const mailbox = mailboxes.get(accountId);
    if (!mailbox) throw new TypeError("a defect in the program");
    const connector = mailbox.connect();
    const failure = failures.get(accountId);
    if (failure) {
      const fail = async (): Promise<never> => {
        throw new ConnectorError(failure.code, failure);
      };
      Object.assign(connector, { beginBaseline: fail, readPage: fail });
    }
    return connector;
  };

  /** Does the work of the scheduler, with a clock that jumps 10 seconds. */
  const runFor = async (durationMs: number): Promise<void> => {
    const job = createAccountJob({
      connection,
      connectorFor,
      clock,
      random: () => 0,
      onFailure: ({ accountId }, error) => reports.push({ accountId, error }),
    });
    for (const end = time + durationMs; time < end; time += 10 * SECOND) {
      for (;;) {
        const lease = await claimDueAccount(connection.db, clock.now());
        if (!lease) break;
        const list = starts.get(lease.accountId) ?? [];
        starts.set(lease.accountId, [...list, (time - begin) / SECOND]);
        const result = await job(lease, new AbortController().signal);
        const next = result?.nextDueAt ?? new Date(time + 5 * MINUTE);
        await releaseLease(connection.db, lease, next);
      }
    }
  };
  const account = async (id: string) => {
    const doc = await findAccount(connection.db, `owner-${id}`, id);
    if (!doc) throw new Error("The account is missing");
    return doc;
  };
  const messageCount = (id: string) =>
    connection.db.collection(COLLECTIONS.mailMessage).countDocuments({ account_id: id });

  beforeAll(async () => {
    connection = await connectDatabase(mongoUri, "inboxrove_job_test");
  });
  beforeEach(async () => {
    await connection.db.dropDatabase();
    await migrateDatabase(connection.db);
    time = begin = Date.now();
    starts = new Map();
    failures = new Map();
    reports = [];
    mailboxes = new Map(["good", "bad"].map((id) => [id, new FakeMailbox()]));
    for (const [id, mailbox] of mailboxes) {
      await mailbox.deliver([mail("1"), mail("2")]);
      await connection.db.collection(COLLECTIONS.mailAccount).insertOne({
        id,
        owner_id: `owner-${id}`,
        connector_kind: "imap",
        label: id,
        lifecycle_state: "active",
        generation: 1,
        fence_revision: 0,
        sync_sequence: decodeInt64("0"),
        ack_sequence: decodeInt64("0"),
        next_due_at: new Date(time),
      });
    }
  });
  afterAll(async () => {
    await connection.db.dropDatabase();
    await connection.close();
  });

  it("syncs a healthy account on time while another account fails", async () => {
    failures.set("bad", { code: "rate_limited" });
    await runFor(31 * MINUTE);

    expect(starts.get("good")).toEqual([0, 300, 600, 900, 1_200, 1_500, 1_800]);
    // 30 seconds, and then the double time after each failure.
    expect(starts.get("bad")).toEqual([0, 30, 90, 210, 450, 930, 1_830]);
    expect(describeHealth(await account("good"), clock.now())).toMatchObject({
      status: "healthy",
      isStale: false,
    });
    expect(describeHealth(await account("bad"), clock.now())).toMatchObject({
      status: "failed",
      code: "rate_limited",
    });
  });

  it("waits as long as the provider asks", async () => {
    failures.set("bad", { code: "rate_limited", retryAfterMs: 20 * MINUTE });
    await runFor(25 * MINUTE);
    expect(starts.get("bad")).toEqual([0, 1_200]);
  });

  it("does not try again after a refused sign-in", async () => {
    failures.set("bad", { code: "auth_failed" });
    await runFor(60 * MINUTE);
    expect(starts.get("bad")).toEqual([0]);
    expect(await account("bad")).toMatchObject({ lifecycle_state: "reauthorization_required" });
  });

  it("keeps the messages during a failure, and becomes healthy without duplicates", async () => {
    await runFor(MINUTE);
    failures.set("bad", { code: "timeout" });
    await runFor(10 * MINUTE);
    expect(await messageCount("bad")).toBe(2);
    expect(describeHealth(await account("bad"), clock.now())).toEqual({
      status: "failed",
      code: "timeout",
      isStale: true,
    });

    failures.clear();
    await mailboxes.get("bad")?.deliver([mail("3")]);
    await runFor(10 * MINUTE);
    expect(await messageCount("bad")).toBe(3);
    expect(await account("bad")).toMatchObject({ health_code: null, failure_count: 0 });
    expect(describeHealth(await account("bad"), clock.now())).toEqual({
      status: "healthy",
      code: null,
      isStale: false,
    });
  });

  it("reports an unexpected error and also waits longer", async () => {
    mailboxes.delete("bad");
    await runFor(2 * MINUTE);
    expect(starts.get("bad")).toEqual([0, 30, 90]);
    expect(reports).toHaveLength(3);
    expect(reports[0]).toMatchObject({ accountId: "bad", error: expect.any(TypeError) });
    expect(await account("bad")).toMatchObject({ health_code: "unavailable" });
  });

  it("records nothing when the job is stopped", async () => {
    const stop = new AbortController();
    stop.abort();
    const lease = await claimDueAccount(connection.db, clock.now());
    if (!lease) throw new Error("No account was due");
    const job = createAccountJob({ connection, connectorFor, clock, onFailure: () => undefined });
    expect(await job(lease, stop.signal)).toBeUndefined();
    expect(await account(lease.accountId)).not.toHaveProperty("health_code");
  });
});

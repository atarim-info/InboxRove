import process from "node:process";
import { Long, MongoClient, type Db } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  COLLECTIONS,
  claimDueAccount,
  migrateDatabase,
  releaseLease,
  renewLease,
  type AccountLease,
} from "../../src/index.js";

const mongoUri = process.env.MONGO_URI ?? "mongodb://127.0.0.1:27017/?replicaSet=rs0";
const NOW = new Date("2026-12-26T12:00:00.000Z");
const at = (seconds: number): Date => new Date(NOW.getTime() + seconds * 1_000);

describe("Account leases", () => {
  let client: MongoClient;
  let db: Db;

  const accounts = () => db.collection(COLLECTIONS.mailAccount);
  const addAccount = (id: string, fields: Record<string, unknown> = {}) =>
    accounts().insertOne({
      id,
      owner_id: `owner-of-${id}`,
      connector_kind: "imap",
      label: id,
      lifecycle_state: "active",
      generation: 1,
      fence_revision: 0,
      sync_sequence: Long.ZERO,
      ack_sequence: Long.ZERO,
      next_due_at: NOW,
      ...fields,
    });
  const claim = async (now = NOW): Promise<AccountLease> => {
    const lease = await claimDueAccount(db, now);
    if (!lease) throw new Error("No account was due");
    return lease;
  };

  beforeAll(async () => {
    client = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 5_000 });
    await client.connect();
    db = client.db("inboxrove_lease_test");
    await migrateDatabase(db);
  });
  beforeEach(() => accounts().deleteMany({}));
  afterAll(async () => {
    await db.dropDatabase();
    await client.close();
  });

  it("gives one due account to only one of many workers", async () => {
    await addAccount("a");
    const claims = await Promise.all(Array.from({ length: 10 }, () => claimDueAccount(db, NOW)));
    const leases = claims.filter((lease) => lease !== null);
    expect(leases).toHaveLength(1);
    expect(leases[0]).toMatchObject({
      accountId: "a",
      ownerId: "owner-of-a",
      connectorKind: "imap",
      generation: 1,
      dueAt: NOW,
      expiresAt: at(120),
    });
  });

  it("gives the account that waits longest first", async () => {
    await addAccount("late", { next_due_at: at(-10) });
    await addAccount("later", { next_due_at: at(-60) });
    expect((await claim()).accountId).toBe("later");
    expect((await claim()).accountId).toBe("late");
  });

  it.each([
    ["is not due yet", { next_due_at: at(1) }],
    ["has no due time", { next_due_at: null }],
    ["is paused", { lifecycle_state: "paused" }],
    ["must sign in again", { lifecycle_state: "reauthorization_required" }],
    ["is being deleted", { lifecycle_state: "deleting" }],
  ])("gives no account that %s", async (_name, fields) => {
    await addAccount("a", fields);
    expect(await claimDueAccount(db, NOW)).toBeNull();
  });

  it("gives an account again only after its lease expired", async () => {
    await addAccount("a");
    const first = await claim();
    expect(await claimDueAccount(db, at(119))).toBeNull();
    const second = await claim(at(120));
    expect(second.accountId).toBe("a");
    expect(second.leaseId).not.toBe(first.leaseId);
  });

  it("renews a lease, but not after it expired", async () => {
    await addAccount("a");
    const lease = await claim();
    expect(await renewLease(db, lease, at(100))).toEqual(at(220));
    expect(await claimDueAccount(db, at(219))).toBeNull();
    expect(await renewLease(db, lease, at(220))).toBeNull();
  });

  it("does not renew a lease that was replaced", async () => {
    await addAccount("a");
    const old = await claim();
    await claim(at(120));
    expect(await renewLease(db, old, at(121))).toBeNull();
  });

  it.each([
    ["the owner paused the account", { lifecycle_state: "paused" }],
    ["the account has a new generation", { generation: 2 }],
  ])("does not renew a lease after %s", async (_name, fields) => {
    await addAccount("a");
    const lease = await claim();
    await accounts().updateOne({ id: "a" }, { $set: fields });
    expect(await renewLease(db, lease, at(1))).toBeNull();
  });

  it("sets the next due time when the job ends", async () => {
    await addAccount("a");
    await releaseLease(db, await claim(), at(300));
    expect(await claimDueAccount(db, at(299))).toBeNull();
    expect((await claim(at(300))).dueAt).toEqual(at(300));
  });

  it("keeps an earlier due time that the owner asked for during the job", async () => {
    await addAccount("a", { next_due_at: at(-30) });
    const lease = await claim();
    await accounts().updateOne({ id: "a" }, { $set: { next_due_at: at(5) } });
    await releaseLease(db, lease, at(300));
    expect((await claim(at(5))).accountId).toBe("a");
  });

  it("does not release the lease of another worker", async () => {
    await addAccount("a");
    const old = await claim();
    const current = await claim(at(120));
    await releaseLease(db, old, at(300));
    expect(await claimDueAccount(db, at(130))).toBeNull();
    expect(await renewLease(db, current, at(130))).toEqual(at(250));
  });

  it("uses an index to find due accounts", async () => {
    const plan = await accounts()
      .find({ lifecycle_state: "active", next_due_at: { $lte: NOW } })
      .sort({ next_due_at: 1 })
      .explain("queryPlanner");
    expect(JSON.stringify(plan)).toContain("idx_account_due");
    expect(JSON.stringify(plan)).not.toContain("COLLSCAN");
  });
});

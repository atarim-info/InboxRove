import process from "node:process";
import { Long, MongoClient, type Db } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  COLLECTIONS,
  LeaseLostError,
  claimDueAccount,
  findAccount,
  migrateDatabase,
  recordSyncFailure,
  type AccountLease,
} from "../../src/index.js";

const mongoUri = process.env.MONGO_URI ?? "mongodb://127.0.0.1:27017/?replicaSet=rs0";
const NOW = new Date("2026-12-26T12:00:00.000Z");
const at = (seconds: number): Date => new Date(NOW.getTime() + seconds * 1_000);

describe("Sync failures", () => {
  let client: MongoClient;
  let db: Db;
  let lease: AccountLease;
  const account = () => findAccount(db, "owner", "account");

  beforeAll(async () => {
    client = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 5_000 });
    await client.connect();
    db = client.db("inboxrove_health_test");
    await migrateDatabase(db);
  });
  beforeEach(async () => {
    await db.collection(COLLECTIONS.mailAccount).deleteMany({});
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
      last_success_at: at(-300),
    });
    const claimed = await claimDueAccount(db, NOW);
    if (!claimed) throw new Error("No account was due");
    lease = claimed;
  });
  afterAll(async () => {
    await db.dropDatabase();
    await client.close();
  });

  it("counts the failures in a row and keeps the last success", async () => {
    expect(await recordSyncFailure(db, lease, "timeout", at(1))).toBe(1);
    expect(await recordSyncFailure(db, lease, "rate_limited", at(2))).toBe(2);
    expect(await account()).toMatchObject({
      lifecycle_state: "active",
      health_code: "rate_limited",
      failure_count: 2,
      last_success_at: at(-300),
    });
  });

  it("stops the account after a refused sign-in", async () => {
    await recordSyncFailure(db, lease, "auth_failed", at(1));
    expect(await account()).toMatchObject({
      lifecycle_state: "reauthorization_required",
      health_code: "auth_failed",
      next_due_at: null,
      lease_id: null,
    });
    expect(await claimDueAccount(db, at(100_000))).toBeNull();
  });

  it("records nothing when another worker has the account", async () => {
    await claimDueAccount(db, at(120));
    await expect(recordSyncFailure(db, lease, "auth_failed", at(121))).rejects.toThrow(
      LeaseLostError,
    );
    expect(await account()).toMatchObject({ lifecycle_state: "active" });
    expect(await account()).not.toHaveProperty("health_code");
  });
});

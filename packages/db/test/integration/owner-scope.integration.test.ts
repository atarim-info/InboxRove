import process from "node:process";
import { Int32, Long } from "mongodb";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  COLLECTIONS,
  connectDatabase,
  createOwnerSession,
  deleteOwnerSession,
  findAccount,
  findMessage,
  findOwnerSession,
  migrateDatabase,
  ownerCollection,
  type DatabaseConnection,
} from "../../src/index.js";

const mongoUri = process.env.MONGO_URI ?? "mongodb://127.0.0.1:27017/?replicaSet=rs0";

const accountOf = (owner: string) => ({
  id: `account-${owner}`,
  owner_id: owner,
  connector_kind: "imap",
  label: `Mail of ${owner}`,
  lifecycle_state: "active",
  generation: new Int32(1),
  fence_revision: new Int32(0),
  sync_sequence: Long.fromNumber(0),
  ack_sequence: Long.fromNumber(0),
});
const messageOf = (owner: string) => ({
  id: `message-${owner}`,
  owner_id: owner,
  account_id: `account-${owner}`,
  source_epoch: "1",
  source_key: "1",
  received_at: new Date(),
  first_observed_at: new Date(),
  from: "sender@example.test",
  to: "alice@example.test",
  subject: `Fixture for ${owner}`,
  unread: true,
  first_seen_sequence: Long.fromNumber(1),
});

describe("Owner scoping of the repository layer", () => {
  let connection: DatabaseConnection;

  beforeAll(async () => {
    connection = await connectDatabase(mongoUri, "inboxrove_owner_scope_test");
    const { db } = connection;
    await db.dropDatabase();
    await migrateDatabase(db);
    await db.collection(COLLECTIONS.mailAccount).insertMany(["a", "b"].map(accountOf));
    await db.collection(COLLECTIONS.mailMessage).insertMany(["a", "b"].map(messageOf));
  });

  afterAll(async () => {
    await connection.db.dropDatabase();
    await connection.close();
  });

  it("finds an account or a message only for its owner", async () => {
    const { db } = connection;
    expect(await findAccount(db, "a", "account-a")).toMatchObject({ id: "account-a" });
    expect(await findMessage(db, "a", "message-a")).toMatchObject({ id: "message-a" });

    expect(await findAccount(db, "a", "account-b")).toBeNull();
    expect(await findMessage(db, "a", "message-b")).toBeNull();
    expect(await findAccount(db, "a", "missing")).toBeNull();
    expect(await findMessage(db, "a", "missing")).toBeNull();
  });

  it("keeps the owner filter when the caller's filter tries to replace it", async () => {
    const accounts = ownerCollection(connection.db, COLLECTIONS.mailAccount, "a");
    const filters = [{}, { owner_id: "b" }, { $or: [{ owner_id: "b" }, { id: "account-b" }] }];
    for (const filter of filters) {
      const found = await accounts.find(filter).toArray();
      expect(found.filter((doc) => doc.owner_id !== "a")).toEqual([]);
      expect((await accounts.findOne(filter))?.owner_id ?? "a").toBe("a");
    }
    expect(await accounts.find({}).toArray()).toHaveLength(1);
  });

  it("does not change a document of another owner", async () => {
    const accounts = ownerCollection(connection.db, COLLECTIONS.mailAccount, "a");
    const foreign = await accounts.updateOne({ id: "account-b" }, { $set: { label: "changed" } });
    expect(foreign.matchedCount).toBe(0);
    const own = await accounts.updateOne({ id: "account-a" }, { $set: { label: "changed" } });
    expect(own.modifiedCount).toBe(1);
    expect(await findAccount(connection.db, "b", "account-b")).toMatchObject({
      label: "Mail of b",
    });
  });

  it("deletes a session only for its owner", async () => {
    const { db } = connection;
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 60_000);
    await createOwnerSession(db, { ownerId: "b", idHash: "hash-b", createdAt: now, expiresAt });
    await deleteOwnerSession(db, "a", "hash-b");
    expect(await findOwnerSession(db, "hash-b", now)).not.toBeNull();
    await deleteOwnerSession(db, "b", "hash-b");
    expect(await findOwnerSession(db, "hash-b", now)).toBeNull();
  });

  it("adds and removes documents only for its owner", async () => {
    const { db } = connection;
    const ledger = (owner: string) =>
      ownerCollection<{ owner_id: string; account_id: string; deleted_at: Date }>(
        db,
        COLLECTIONS.deletionLedger,
        owner,
      );
    const other = { account_id: "gone", deleted_at: new Date(), owner_id: "b" };
    await ledger("a").insertOne(other);
    expect(await ledger("b").findOne({})).toBeNull();
    expect(await ledger("a").findOne({})).toMatchObject({ account_id: "gone", owner_id: "a" });

    expect((await ledger("b").deleteMany({})).deletedCount).toBe(0);
    expect((await ledger("a").deleteMany({})).deletedCount).toBe(1);
  });

  it("returns 64-bit numbers as Long", async () => {
    const account = await findAccount(connection.db, "a", "account-a");
    expect(account?.sync_sequence).toEqual(Long.ZERO);
  });
});

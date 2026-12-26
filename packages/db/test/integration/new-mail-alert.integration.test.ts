import process from "node:process";
import { MongoClient, type Db } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  COLLECTIONS,
  claimNewMailAlert,
  decodeInt64,
  migrateDatabase,
  type MailAccountDoc,
} from "../../src/index.js";

const mongoUri = process.env.MONGO_URI ?? "mongodb://127.0.0.1:27017/?replicaSet=rs0";

describe("claimNewMailAlert", () => {
  let client: MongoClient;
  let db: Db;
  let messageCount = 0;

  const claim = (ownerId = "owner") => claimNewMailAlert(db, ownerId, "account");
  const accounts = () => db.collection<MailAccountDoc>(COLLECTIONS.mailAccount);
  /** Publishes new messages with this account sequence. A baseline also acknowledges them. */
  const publish = async (sequence: number, count: number, isBaseline = false) => {
    const value = decodeInt64(String(sequence));
    for (let i = 0; i < count; i += 1) {
      messageCount += 1;
      await db.collection(COLLECTIONS.mailMessage).insertOne({
        id: `message-${messageCount}`,
        owner_id: "owner",
        account_id: "account",
        source_epoch: "1",
        source_key: String(messageCount),
        received_at: new Date(),
        first_observed_at: new Date(),
        from: "",
        to: "",
        subject: "",
        unread: true,
        first_seen_sequence: value,
      });
    }
    await accounts().updateOne(
      { id: "account" },
      { $set: { sync_sequence: value, ...(isBaseline && { ack_sequence: value }) } },
    );
  };

  beforeAll(async () => {
    client = await new MongoClient(mongoUri).connect();
    db = client.db("inboxrove_new_mail_alert_test");
    await db.dropDatabase();
    await migrateDatabase(db);
  });
  beforeEach(async () => {
    await db.collection(COLLECTIONS.mailMessage).deleteMany({});
    await accounts().deleteMany({});
    await accounts().insertOne({
      id: "account",
      owner_id: "owner",
      connector_kind: "imap",
      label: "Fixture",
      lifecycle_state: "active",
      generation: 1,
      fence_revision: 0,
      sync_sequence: decodeInt64("0"),
      ack_sequence: decodeInt64("0"),
    });
  });
  afterAll(async () => {
    await db.dropDatabase();
    await client.close();
  });

  it("is silent for a baseline, and for a publication without new messages", async () => {
    await publish(1, 3, true);
    expect(await claim()).toBe(0);
    await publish(2, 0);
    expect(await claim()).toBe(0);
  });

  it("counts each message one time, also when many workers ask together", async () => {
    await publish(1, 3, true);
    await publish(2, 1);
    const counts = await Promise.all(Array.from({ length: 5 }, () => claim()));
    expect(counts.sort()).toEqual([0, 0, 0, 0, 1]);
    await publish(3, 2);
    expect(await claim()).toBe(2);
    expect(await claim()).toBe(0);
  });

  it("includes the messages of a publication that had no alert, but no acknowledged ones", async () => {
    await publish(1, 1);
    await publish(2, 1);
    await publish(3, 1);
    await accounts().updateOne({ id: "account" }, { $set: { ack_sequence: decodeInt64("1") } });
    expect(await claim()).toBe(2);
  });

  it("gives nothing for a paused account or for another owner", async () => {
    await publish(1, 1);
    expect(await claim("other")).toBe(0);
    await accounts().updateOne({ id: "account" }, { $set: { lifecycle_state: "paused" } });
    expect(await claim()).toBe(0);
  });
});

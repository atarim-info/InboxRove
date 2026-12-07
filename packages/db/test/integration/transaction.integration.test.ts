import process from "node:process";
import { MongoClient } from "mongodb";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const mongoUri = process.env.MONGO_URI ?? "mongodb://127.0.0.1:27017/?replicaSet=rs0";

describe("MongoDB replica-set transaction integration", () => {
  let client: MongoClient;

  beforeAll(async () => {
    client = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 5_000 });
    await client.connect();
  });

  afterAll(async () => {
    await client.db("inboxrove_integration_test").dropDatabase();
    await client.close();
  });

  it("commits a multi-document transaction and reads the committed state", async () => {
    const db = client.db("inboxrove_integration_test");
    const collection = db.collection<{ _id: string; kind: string }>("tx_smoke");
    const session = client.startSession();

    try {
      await session.withTransaction(
        async () => {
          await collection.insertOne({ _id: "tx-1", kind: "first" }, { session });
          await collection.insertOne({ _id: "tx-2", kind: "second" }, { session });
        },
        {
          readConcern: { level: "snapshot" },
          writeConcern: { w: "majority" },
        },
      );
    } finally {
      await session.endSession();
    }

    const docs = await collection.find({}).sort({ _id: 1 }).toArray();
    expect(docs).toEqual([
      { _id: "tx-1", kind: "first" },
      { _id: "tx-2", kind: "second" },
    ]);
  });
});

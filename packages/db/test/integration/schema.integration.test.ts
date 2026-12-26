import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { Long, MongoClient } from "mongodb";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { verifyStartup } from "../../../core/src/index.js";
import {
  COLLECTIONS,
  decodeInt64,
  encodeInt64,
  migrateDatabase,
  readSchemaVersion,
  withDbTransaction,
} from "../../src/index.js";

const mongoUri = process.env.MONGO_URI ?? "mongodb://127.0.0.1:27017/?replicaSet=rs0";
const testDbName = "inboxrove_schema_integration_test";

describe("Database schema bootstrap integration", () => {
  let client: MongoClient;
  let tempDir: string;
  let keyFile: string;

  beforeAll(async () => {
    client = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 5_000 });
    await client.connect();
    await client.db(testDbName).dropDatabase();

    tempDir = mkdtempSync(join(tmpdir(), "inboxrove-db-test-"));
    keyFile = join(tempDir, "vault.key");
    writeFileSync(keyFile, "k".repeat(64), "utf8");
  });

  afterAll(async () => {
    await client.db(testDbName).dropDatabase();
    await client.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("refuses startup on an unmigrated database, then migrates idempotently", async () => {
    const db = client.db(testDbName);

    await expect(
      verifyStartup(
        { readSchemaVersion: () => readSchemaVersion(db) },
        {
          MONGO_URI: mongoUri,
          MONGO_DB_NAME: testDbName,
          VAULT_KEY_FILE: keyFile,
          SESSION_SECRET: "s".repeat(32),
          ACK_TOKEN_SECRET: "a".repeat(32),
        },
      ),
    ).rejects.toMatchObject({
      name: "StartupConfigError",
      code: "SCHEMA_VERSION_MISMATCH",
    });

    const first = await migrateDatabase(db);
    expect(first).toEqual({ version: 12, applied: true });

    const second = await migrateDatabase(db);
    expect(second).toEqual({ version: 12, applied: false });

    const verified = await verifyStartup(
      { readSchemaVersion: () => readSchemaVersion(db) },
      {
        MONGO_URI: mongoUri,
        MONGO_DB_NAME: testDbName,
        VAULT_KEY_FILE: keyFile,
        SESSION_SECRET: "s".repeat(32),
        ACK_TOKEN_SECRET: "a".repeat(32),
      },
    );
    expect(verified.schemaVersion).toBe(12);
  });

  it("replaces the search index of an older version", async () => {
    const collection = client.db(testDbName).collection(COLLECTIONS.mailMessage);
    await collection.dropIndex("idx_message_owner_search");
    await collection.createIndex({ subject: "text" }, { name: "idx_message_search" });
    await migrateDatabase(client.db(testDbName));
    const names = (await collection.listIndexes().toArray()).map(({ name }) => name as string);
    expect(names).toContain("idx_message_owner_search");
    expect(names).not.toContain("idx_message_search");
  });

  it("enforces unique (account_id, source_epoch, source_key) and Int64 round trips", async () => {
    const db = client.db(testDbName);
    const messages = db.collection(COLLECTIONS.mailMessage);
    const highSeq = Long.fromString("9007199254740993");

    await withDbTransaction(client, async (session) => {
      await messages.insertOne(
        {
          id: "msg-1",
          owner_id: "owner-1",
          account_id: "acct-1",
          source_epoch: "1",
          source_key: "uid-10",
          received_at: new Date("2026-12-01T10:00:00Z"),
          first_observed_at: new Date("2026-12-01T10:01:00Z"),
          from: "Alice <alice@example.test>",
          to: "owner@example.test",
          subject: "Schema test",
          snippet: "Plain text snippet",
          unread: true,
          first_seen_sequence: highSeq,
        },
        { session },
      );
    });

    await expect(
      messages.insertOne({
        id: "msg-2",
        owner_id: "owner-1",
        account_id: "acct-1",
        source_epoch: "1",
        source_key: "uid-10",
        received_at: new Date("2026-12-01T10:00:00Z"),
        first_observed_at: new Date("2026-12-01T10:01:00Z"),
        from: "Alice <alice@example.test>",
        to: "owner@example.test",
        subject: "Duplicate source key",
        unread: true,
        first_seen_sequence: highSeq,
      }),
    ).rejects.toThrow(/E11000/);

    const stored = await messages.findOne({ id: "msg-1" });
    expect(stored).not.toBeNull();
    const jsonRoundTrip = JSON.parse(
      JSON.stringify({ seq: encodeInt64(stored?.first_seen_sequence as Long) }),
    ) as { seq: string };
    expect(decodeInt64(jsonRoundTrip.seq).toString()).toBe("9007199254740993");
  });
});

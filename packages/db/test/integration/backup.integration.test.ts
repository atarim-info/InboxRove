import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { Int32, Long, MongoClient } from "mongodb";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  COLLECTIONS,
  migrateDatabase,
  reconcileRestoredDatabase,
  recordAccountDeletion,
} from "../../src/index.js";

const mongoUri = process.env.MONGO_URI ?? "mongodb://127.0.0.1:27017/?replicaSet=rs0";
const testDbName = "inboxrove_backup_integration_test";

function runDockerMongoTool(
  tool: "mongodump" | "mongorestore",
  extraArgs: string[],
  input?: Buffer,
): Buffer {
  const args = [
    "compose",
    "-f",
    "infra/compose.dev.yaml",
    "exec",
    "-T",
    "mongo",
    tool,
    "--uri=mongodb://127.0.0.1:27017/?replicaSet=rs0",
    ...extraArgs,
  ];
  const res = spawnSync("docker", args, {
    input,
    maxBuffer: 64 * 1024 * 1024,
  });
  if (res.status !== 0) {
    throw new Error(`${tool} failed: ${res.stderr?.toString("utf8")}`);
  }
  return res.stdout;
}

describe("Backup and restore with deletion ledger integration", () => {
  let client: MongoClient;
  let tempDir: string;

  beforeAll(async () => {
    client = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 5_000 });
    await client.connect();
    await client.db(testDbName).dropDatabase();
    tempDir = mkdtempSync(join(tmpdir(), "inboxrove-backup-test-"));
  });

  afterAll(async () => {
    await client.db(testDbName).dropDatabase();
    await client.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("keeps disconnected accounts deleted after backup and restore", async () => {
    const db = client.db(testDbName);
    await migrateDatabase(db);

    const accounts = db.collection(COLLECTIONS.mailAccount);
    const messages = db.collection(COLLECTIONS.mailMessage);
    const now = new Date();

    await accounts.insertMany([
      {
        id: "acct-keep",
        owner_id: "owner-1",
        connector_kind: "imap",
        label: "Keep",
        lifecycle_state: "active",
        generation: new Int32(1),
        fence_revision: new Int32(0),
        sync_sequence: Long.fromNumber(1),
        ack_sequence: Long.fromNumber(1),
      },
      {
        id: "acct-del",
        owner_id: "owner-1",
        connector_kind: "imap",
        label: "Delete Me",
        lifecycle_state: "active",
        generation: new Int32(1),
        fence_revision: new Int32(0),
        sync_sequence: Long.fromNumber(2),
        ack_sequence: Long.fromNumber(1),
      },
    ]);

    await messages.insertMany([
      {
        id: "m-keep",
        owner_id: "owner-1",
        account_id: "acct-keep",
        source_epoch: "1",
        source_key: "uid-1",
        received_at: now,
        first_observed_at: now,
        from: "a@example.test",
        to: "keep@example.test",
        subject: "Kept",
        unread: false,
        first_seen_sequence: Long.fromNumber(1),
      },
      {
        id: "m-del",
        owner_id: "owner-1",
        account_id: "acct-del",
        source_epoch: "1",
        source_key: "uid-2",
        received_at: now,
        first_observed_at: now,
        from: "b@example.test",
        to: "del@example.test",
        subject: "Deleted",
        unread: true,
        first_seen_sequence: Long.fromNumber(2),
      },
    ]);

    const archivePath = join(tempDir, "backup.archive.gz");
    const dumpBytes = runDockerMongoTool("mongodump", [
      `--db=${testDbName}`,
      "--gzip",
      "--archive",
    ]);
    writeFileSync(archivePath, dumpBytes);

    // Simulate disconnecting acct-del after the backup was taken.
    const ledgerPath = join(tempDir, "deletion-ledger.json");
    await recordAccountDeletion(db, ledgerPath, { ownerId: "owner-1", accountId: "acct-del" });
    await accounts.deleteOne({ id: "acct-del" });
    await messages.deleteMany({ account_id: "acct-del" });

    // Restore from the older backup and reconcile against the deletion ledger.
    runDockerMongoTool(
      "mongorestore",
      [`--nsInclude=${testDbName}.*`, "--drop", "--gzip", "--archive"],
      readFileSync(archivePath),
    );
    const reconciled = await reconcileRestoredDatabase(db, ledgerPath);
    expect(reconciled).toEqual({ mode: "reconciled", purgedAccounts: 1 });

    expect(await accounts.findOne({ id: "acct-del" })).toBeNull();
    expect(await messages.findOne({ account_id: "acct-del" })).toBeNull();
    expect(await accounts.findOne({ id: "acct-keep" })).not.toBeNull();
    expect(await messages.findOne({ account_id: "acct-keep" })).not.toBeNull();

    // Missing ledger file fails closed into maintenance mode (pauses all accounts).
    const missingLedgerResult = await reconcileRestoredDatabase(
      db,
      join(tempDir, "missing-ledger.json"),
    );
    expect(missingLedgerResult).toEqual({ mode: "maintenance", purgedAccounts: 0 });
    const keptAfterMissing = await accounts.findOne({ id: "acct-keep" });
    expect(keptAfterMissing?.lifecycle_state).toBe("paused");
  });
});

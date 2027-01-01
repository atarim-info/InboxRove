import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { connect, createServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { Int32, Long, MongoClient, type Db } from "mongodb";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  COLLECTIONS,
  connectAndReconcile,
  migrateDatabase,
  reconcileRestoredDatabase,
  recordAccountDeletion,
} from "../../src/index.js";

const mongoUri = process.env.MONGO_URI ?? "mongodb://127.0.0.1:27017/?replicaSet=rs0";
const testDbName = "inboxrove_backup_integration_test";

const ACCOUNT_DATA_COLLECTIONS = [
  COLLECTIONS.mailCredential,
  COLLECTIONS.mailMessage,
  COLLECTIONS.messageIdentity,
  COLLECTIONS.syncCheckpoint,
  COLLECTIONS.syncStage,
];

// Runs the same commands that the owner runs, so the drill covers the scripts too.
function runOps(script: "ops:backup" | "ops:restore", env: Record<string, string>) {
  const res = spawnSync("pnpm", ["--silent", script], {
    env: { ...process.env, MONGO_DB_NAME: testDbName, ...env },
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  return { status: res.status, output: `${res.stdout}${res.stderr}` };
}

function account(id: string, lifecycleState = "active") {
  return {
    id,
    owner_id: "owner-1",
    connector_kind: "imap",
    label: id,
    lifecycle_state: lifecycleState,
    generation: new Int32(1),
    fence_revision: new Int32(0),
    sync_sequence: Long.fromNumber(1),
    ack_sequence: Long.fromNumber(1),
  };
}

async function seedAccountData(db: Db, accountId: string): Promise<void> {
  const now = new Date();
  const scope = { owner_id: "owner-1", account_id: accountId };
  const source = { ...scope, source_epoch: "1", source_key: "uid-1" };
  await db.collection(COLLECTIONS.mailCredential).insertOne({
    ...scope,
    key_version: new Int32(1),
    nonce: "nonce",
    ciphertext: "ciphertext",
    updated_at: now,
  });
  await db.collection(COLLECTIONS.mailMessage).insertOne({
    ...source,
    id: `m-${accountId}`,
    received_at: now,
    first_observed_at: now,
    from: "a@example.test",
    to: "b@example.test",
    subject: "Fixture",
    unread: true,
    first_seen_sequence: Long.fromNumber(1),
  });
  await db.collection(COLLECTIONS.messageText).insertOne({
    ...scope,
    message_id: `m-${accountId}`,
    status: "ready",
    requested_at: now,
    expires_at: new Date(now.getTime() + 3_600_000),
    text: "The text of an opened message",
  });
  await db.collection(COLLECTIONS.messageIdentity).insertOne({
    ...source,
    first_observed_at: now,
    first_seen_sequence: Long.fromNumber(1),
  });
  await db.collection(COLLECTIONS.syncCheckpoint).insertOne({
    ...scope,
    generation: new Int32(1),
    mode: "incremental",
    source_epoch: "1",
  });
  await db.collection(COLLECTIONS.syncStage).insertOne({
    ...scope,
    generation: new Int32(1),
    scan_id: "scan-1",
    page_index: new Int32(0),
    upserts: [],
    removals: [],
  });
}

describe("Backup and restore with deletion ledger integration", () => {
  let client: MongoClient;
  let db: Db;
  let tempDir: string;
  let ledgerPath: string;

  beforeAll(async () => {
    client = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 5_000 });
    await client.connect();
    db = client.db(testDbName);
    tempDir = mkdtempSync(join(tmpdir(), "inboxrove-backup-test-"));
  });

  beforeEach(async () => {
    await db.dropDatabase();
    await migrateDatabase(db);
    ledgerPath = join(mkdtempSync(join(tempDir, "case-")), "deletion-ledger.json");
  });

  afterAll(async () => {
    await db.dropDatabase();
    await client.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  const lifecycleStates = async () =>
    Object.fromEntries(
      (await db.collection(COLLECTIONS.mailAccount).find().toArray()).map((a) => [
        a.id as string,
        a.lifecycle_state as string,
      ]),
    );

  it("keeps a disconnected account deleted through ops:backup and ops:restore", async () => {
    const accounts = db.collection(COLLECTIONS.mailAccount);
    await accounts.insertMany([account("acct-keep"), account("acct-del")]);
    await db.collection(COLLECTIONS.ownerSession).insertOne({
      id_hash: "old-session",
      owner_id: "owner-1",
      created_at: new Date(),
      expires_at: new Date(Date.now() + 3_600_000),
    });
    await db.collection(COLLECTIONS.ownerDevice).insertOne({
      id: "old-phone",
      owner_id: "owner-1",
      name: "Phone",
      public_key: "fixture",
      created_at: new Date(),
      last_seen_at: new Date(),
    });
    await seedAccountData(db, "acct-keep");
    await seedAccountData(db, "acct-del");

    const backupDir = mkdtempSync(join(tempDir, "backups-"));
    const backupFile = join(backupDir, "backup.archive.gz");
    const env = { BACKUP_FILE: backupFile, DELETION_LEDGER_FILE: ledgerPath };

    const backup = runOps("ops:backup", env);
    expect(backup.status, backup.output).toBe(0);
    expect(statSync(backupFile).size).toBeGreaterThan(0);
    expect(readdirSync(backupDir)).toEqual(["backup.archive.gz"]);

    // The owner disconnects acct-del after the backup.
    await recordAccountDeletion(db, ledgerPath, { ownerId: "owner-1", accountId: "acct-del" });
    await accounts.deleteOne({ id: "acct-del" });
    for (const name of ACCOUNT_DATA_COLLECTIONS) {
      await db.collection(name).deleteMany({ account_id: "acct-del" });
    }

    const restore = runOps("ops:restore", env);
    expect(restore.status, restore.output).toBe(0);
    expect(restore.output).toContain("mode=reconciled");

    expect(await lifecycleStates()).toEqual({ "acct-keep": "active" });
    for (const name of ACCOUNT_DATA_COLLECTIONS) {
      expect(await db.collection(name).distinct("account_id"), name).toEqual(["acct-keep"]);
    }
    // A session or a phone that ended after the backup must not come back.
    expect(await db.collection(COLLECTIONS.ownerSession).countDocuments()).toBe(0);
    expect(await db.collection(COLLECTIONS.ownerDevice).countDocuments()).toBe(0);
    // mongorestore --drop replaced this collection with the older copy.
    expect(await db.collection(COLLECTIONS.deletionLedger).distinct("account_id")).toEqual([
      "acct-del",
    ]);
  }, 60_000);

  it("pauses accounts and exits with an error when the archive is damaged", async () => {
    await db.collection(COLLECTIONS.mailAccount).insertOne(account("acct-1"));
    const backupFile = join(tempDir, "damaged.archive.gz");
    writeFileSync(backupFile, "not an archive");
    writeFileSync(ledgerPath, JSON.stringify({ entries: [] }));

    const restore = runOps("ops:restore", {
      BACKUP_FILE: backupFile,
      DELETION_LEDGER_FILE: ledgerPath,
    });

    expect(restore.status, restore.output).not.toBe(0);
    expect(await lifecycleStates(), restore.output).toEqual({ "acct-1": "paused" });
  }, 60_000);

  it("tries again when the first connection after the restore fails", async () => {
    await db.collection(COLLECTIONS.mailAccount).insertOne(account("acct-1"));
    const target = new URL(mongoUri);
    const startedAt = Date.now();
    // Drops every connection for longer than one connection attempt, then forwards.
    const proxy = createServer((socket) => {
      if (Date.now() - startedAt < 6_000) {
        socket.destroy();
        return;
      }
      const upstream = connect(Number(target.port || 27017), target.hostname);
      socket.on("error", () => upstream.destroy());
      upstream.on("error", () => socket.destroy());
      socket.pipe(upstream).pipe(socket);
    });
    await new Promise<void>((done) => proxy.listen(0, "127.0.0.1", done));
    const port = (proxy.address() as AddressInfo).port;

    try {
      const uri = `mongodb://127.0.0.1:${port}/?directConnection=true`;
      expect(await connectAndReconcile(uri, testDbName, ledgerPath, false)).toMatchObject({
        mode: "maintenance",
        reason: "restore_failed",
      });
    } finally {
      proxy.close();
    }
    expect(await lifecycleStates()).toEqual({ "acct-1": "paused" });
  }, 60_000);

  it("warns that accounts can still be active when it cannot reach the database", () => {
    const backupFile = join(tempDir, "unreachable.archive.gz");
    writeFileSync(backupFile, "not an archive");

    const restore = runOps("ops:restore", {
      BACKUP_FILE: backupFile,
      DELETION_LEDGER_FILE: ledgerPath,
      MONGO_URI: "mongodb://127.0.0.1:1/?directConnection=true",
    });

    expect(restore.status, restore.output).toBe(1);
    expect(restore.output).toContain("Accounts can still be active");
  }, 60_000);

  it("keeps the previous backup when a new backup fails", () => {
    const backupFile = join(mkdtempSync(join(tempDir, "backups-")), "backup.archive.gz");
    writeFileSync(backupFile, "previous backup");

    // The host is not local, so the script must not use the dev container instead.
    const backup = runOps("ops:backup", {
      BACKUP_FILE: backupFile,
      MONGO_URI: "mongodb://db.invalid:27017/?serverSelectionTimeoutMS=1000",
    });

    expect(backup.status, backup.output).not.toBe(0);
    expect(statSync(backupFile).size).toBe("previous backup".length);
    expect(existsSync(`${backupFile}.partial`)).toBe(false);
  }, 60_000);

  it("refuses to back up a database without collections", () => {
    const backupFile = join(mkdtempSync(join(tempDir, "backups-")), "backup.archive.gz");
    writeFileSync(backupFile, "previous backup");

    const backup = runOps("ops:backup", {
      BACKUP_FILE: backupFile,
      DELETION_LEDGER_FILE: ledgerPath,
      MONGO_DB_NAME: "inboxrove_backup_typo_test",
    });

    expect(backup.status, backup.output).not.toBe(0);
    expect(backup.output).toContain("has no collections");
    expect(statSync(backupFile).size).toBe("previous backup".length);
    expect(existsSync(ledgerPath)).toBe(false);
  }, 60_000);

  it("keeps the previous backup when mongodump fails", () => {
    const backupFile = join(mkdtempSync(join(tempDir, "backups-")), "backup.archive.gz");
    writeFileSync(backupFile, "previous backup");
    // The database in the URI conflicts with --db, so an installed mongodump fails.
    // Without the tools, the unknown compose project has no container to run it in.
    const uri = new URL(mongoUri);
    uri.pathname = "/another_database";

    const backup = runOps("ops:backup", {
      BACKUP_FILE: backupFile,
      DELETION_LEDGER_FILE: ledgerPath,
      MONGO_URI: uri.toString(),
      COMPOSE_PROJECT_NAME: "inboxrove-no-such-project",
    });

    expect(backup.status, backup.output).not.toBe(0);
    expect(backup.output).toContain("Backup failed");
    expect(statSync(backupFile).size).toBe("previous backup".length);
    expect(existsSync(`${backupFile}.partial`)).toBe(false);
  }, 60_000);

  it("restores cleanly when no account was ever disconnected", async () => {
    await db.collection(COLLECTIONS.mailAccount).insertOne(account("acct-1"));
    const env = {
      BACKUP_FILE: join(mkdtempSync(join(tempDir, "backups-")), "backup.archive.gz"),
      DELETION_LEDGER_FILE: ledgerPath,
    };

    const backup = runOps("ops:backup", env);
    expect(backup.status, backup.output).toBe(0);
    expect(existsSync(ledgerPath)).toBe(true);

    const restore = runOps("ops:restore", env);
    expect(restore.status, restore.output).toBe(0);
    expect(restore.output).toContain("mode=reconciled");
    expect(await lifecycleStates()).toEqual({ "acct-1": "active" });
  }, 60_000);

  it("does not replace a lost ledger with an empty one", async () => {
    await db
      .collection(COLLECTIONS.deletionLedger)
      .insertOne({ account_id: "acct-del", owner_id: "owner-1", deleted_at: new Date() });

    const backup = runOps("ops:backup", {
      BACKUP_FILE: join(mkdtempSync(join(tempDir, "backups-")), "backup.archive.gz"),
      DELETION_LEDGER_FILE: ledgerPath,
    });

    expect(backup.status, backup.output).toBe(0);
    expect(existsSync(ledgerPath)).toBe(false);
  }, 60_000);

  it("does not replace a ledger that was missing at a restore with an empty one", async () => {
    await db.collection(COLLECTIONS.mailAccount).insertOne(account("acct-del"));
    // A restore of a backup from before the deletion, after the ledger file was lost.
    await reconcileRestoredDatabase(db, ledgerPath);

    const env = {
      BACKUP_FILE: join(mkdtempSync(join(tempDir, "backups-")), "backup.archive.gz"),
      DELETION_LEDGER_FILE: ledgerPath,
    };
    const backup = runOps("ops:backup", env);
    expect(backup.status, backup.output).toBe(0);
    expect(existsSync(ledgerPath)).toBe(false);

    // The owner recovers the ledger. The next backup can work as usual again.
    writeFileSync(ledgerPath, JSON.stringify({ entries: [] }));
    await reconcileRestoredDatabase(db, ledgerPath);
    rmSync(ledgerPath);
    expect(runOps("ops:backup", env).status).toBe(0);
    expect(existsSync(ledgerPath)).toBe(true);
  }, 60_000);

  it("fails a restore that loads no documents", () => {
    const env = {
      BACKUP_FILE: join(mkdtempSync(join(tempDir, "backups-")), "backup.archive.gz"),
      DELETION_LEDGER_FILE: ledgerPath,
    };
    const backup = runOps("ops:backup", env);
    expect(backup.status, backup.output).toBe(0);

    const restore = runOps("ops:restore", { ...env, MONGO_DB_NAME: "inboxrove_backup_other_test" });

    expect(restore.status, restore.output).toBe(1);
    expect(restore.output).toContain("No documents were restored");
  }, 60_000);

  // Windows cannot start a script file as a stand-in for mongorestore.
  it.skipIf(process.platform === "win32")(
    "removes disconnected accounts when it cannot read the mongorestore summary",
    async () => {
      // A mongorestore that restored acct-del, but prints an unknown summary text.
      const binDir = mkdtempSync(join(tempDir, "bin-"));
      writeFileSync(join(binDir, "mongorestore"), "#!/bin/sh\necho done >&2\n", { mode: 0o755 });
      await db.collection(COLLECTIONS.mailAccount).insertOne(account("acct-del"));
      const entry = {
        accountId: "acct-del",
        ownerId: "owner-1",
        deletedAt: "2026-12-01T00:00:00Z",
      };
      writeFileSync(ledgerPath, JSON.stringify({ entries: [entry] }));
      const backupFile = join(binDir, "backup.archive.gz");
      writeFileSync(backupFile, "stand-in");

      const restore = runOps("ops:restore", {
        BACKUP_FILE: backupFile,
        DELETION_LEDGER_FILE: ledgerPath,
        PATH: `${binDir}:${process.env.PATH ?? ""}`,
      });

      expect(await lifecycleStates(), restore.output).toEqual({});
      expect(restore.status, restore.output).toBe(1);
      expect(restore.output).toContain("No documents were restored");
    },
    60_000,
  );

  it("keeps the paused count when the restore failed and the ledger is missing", async () => {
    await db.collection(COLLECTIONS.mailAccount).insertOne(account("acct-1"));

    expect(await connectAndReconcile(mongoUri, testDbName, ledgerPath, false)).toEqual({
      mode: "maintenance",
      reason: "restore_failed",
      pausedAccounts: 1,
    });
  });

  it.each([
    ["missing", null],
    ["invalid", '{ "entries": ['],
  ])("pauses only active accounts when the ledger is %s", async (reason, content) => {
    await db
      .collection(COLLECTIONS.mailAccount)
      .insertMany([
        account("acct-active"),
        account("acct-reauth", "reauthorization_required"),
        account("acct-deleting", "deleting"),
      ]);
    if (content !== null) {
      writeFileSync(ledgerPath, content);
    }

    expect(await reconcileRestoredDatabase(db, ledgerPath)).toEqual({
      mode: "maintenance",
      reason: `ledger_${reason}`,
      pausedAccounts: 1,
    });
    expect(await lifecycleStates()).toEqual({
      "acct-active": "paused",
      "acct-reauth": "reauthorization_required",
      "acct-deleting": "deleting",
    });
  });
});

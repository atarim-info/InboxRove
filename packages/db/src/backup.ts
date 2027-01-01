import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { Int32, MongoClient, type Db } from "mongodb";
import { COLLECTIONS } from "./schema.js";

export interface DeletionLedgerEntry {
  readonly accountId: string;
  readonly ownerId: string;
  readonly deletedAt: string;
}

export interface DeletionLedgerFile {
  readonly entries: DeletionLedgerEntry[];
}

export type MaintenanceReason = "ledger_missing" | "ledger_invalid" | "restore_failed";

export type ReconcileResult =
  | { readonly mode: "reconciled"; readonly purgedAccounts: number }
  | {
      readonly mode: "maintenance";
      readonly reason: MaintenanceReason;
      readonly pausedAccounts: number;
    };

// Every collection that holds rows for one account, keyed by account_id.
const ACCOUNT_DATA_COLLECTIONS = [
  COLLECTIONS.mailCredential,
  COLLECTIONS.mailMessage,
  COLLECTIONS.messageIdentity,
  COLLECTIONS.messageText,
  COLLECTIONS.syncCheckpoint,
  COLLECTIONS.syncStage,
] as const;

function isLedgerEntry(value: unknown): value is DeletionLedgerEntry {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const entry = value as Record<string, unknown>;
  return (
    typeof entry.accountId === "string" &&
    entry.accountId.length > 0 &&
    typeof entry.ownerId === "string" &&
    typeof entry.deletedAt === "string" &&
    !Number.isNaN(Date.parse(entry.deletedAt))
  );
}

export function readDeletionLedgerFile(ledgerPath: string): DeletionLedgerFile | null {
  if (!existsSync(ledgerPath)) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(ledgerPath, "utf8"));
  } catch {
    throw new Error(`Invalid deletion ledger, cannot read JSON: ${ledgerPath}`);
  }
  const entries = (parsed as { entries?: unknown } | null)?.entries;
  if (!Array.isArray(entries) || !entries.every(isLedgerEntry)) {
    throw new Error(`Invalid deletion ledger format: ${ledgerPath}`);
  }
  return { entries };
}

/**
 * Runs before a backup. Refuses a database without collections, such as a mistyped name.
 * Creates an empty ledger file only if no account was ever disconnected, so that a lost
 * ledger stays an error.
 */
export async function prepareBackup(
  mongoUri: string,
  dbName: string,
  ledgerPath: string,
): Promise<void> {
  const client = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 5_000 });
  try {
    await client.connect();
    const db = client.db(dbName);
    if ((await db.listCollections().toArray()).length === 0) {
      throw new Error(`Database ${dbName} has no collections. Check MONGO_DB_NAME.`);
    }
    const deletions = await db.collection(COLLECTIONS.deletionLedger).countDocuments();
    const ledgerLost = await systemMeta(db).findOne({ _id: LEDGER_LOST_MARK });
    if (deletions === 0 && !ledgerLost && !existsSync(ledgerPath)) {
      mkdirSync(dirname(ledgerPath), { recursive: true });
      writeFileSync(ledgerPath, JSON.stringify({ entries: [] }, null, 2) + "\n", {
        encoding: "utf8",
        mode: 0o600,
        flag: "wx",
      });
    }
  } finally {
    await client.close();
  }
}

async function upsertLedgerRow(db: Db, entry: DeletionLedgerEntry): Promise<void> {
  await db.collection(COLLECTIONS.deletionLedger).updateOne(
    { account_id: entry.accountId },
    {
      $set: {
        account_id: entry.accountId,
        owner_id: entry.ownerId,
        deleted_at: new Date(entry.deletedAt),
      },
    },
    { upsert: true },
  );
}

export async function recordAccountDeletion(
  db: Db,
  ledgerPath: string,
  account: { readonly accountId: string; readonly ownerId: string },
): Promise<void> {
  const entry: DeletionLedgerEntry = {
    accountId: account.accountId,
    ownerId: account.ownerId,
    deletedAt: new Date().toISOString(),
  };
  await upsertLedgerRow(db, entry);

  const existing = readDeletionLedgerFile(ledgerPath)?.entries ?? [];
  const entries = [...existing.filter((e) => e.accountId !== entry.accountId), entry];

  // Write a new file, then rename it. A crash cannot leave a half-written ledger.
  mkdirSync(dirname(ledgerPath), { recursive: true });
  const partialPath = `${ledgerPath}.partial`;
  writeFileSync(partialPath, JSON.stringify({ entries }, null, 2) + "\n", {
    encoding: "utf8",
    mode: 0o600,
  });
  renameSync(partialPath, ledgerPath);
}

async function enterMaintenance(db: Db, reason: MaintenanceReason): Promise<ReconcileResult> {
  // Only active accounts sync. Keep the other states, so that a half-finished
  // disconnect ("deleting") does not become an account that the owner can resume.
  const paused = await db
    .collection(COLLECTIONS.mailAccount)
    .updateMany(
      { lifecycle_state: "active" },
      { $set: { lifecycle_state: "paused" }, $inc: { generation: 1 } },
    );
  if (reason !== "restore_failed") {
    await markLedgerLost(db);
  }
  return { mode: "maintenance", reason, pausedAccounts: paused.modifiedCount };
}

export async function reconcileRestoredDatabase(
  db: Db,
  ledgerPath: string,
): Promise<ReconcileResult> {
  // The backup can hold sessions and phones that ended later. The owner signs in again, and
  // connects each phone again.
  await db.collection(COLLECTIONS.ownerSession).deleteMany({});
  await db.collection(COLLECTIONS.ownerDevice).deleteMany({});
  await db.collection(COLLECTIONS.devicePairing).deleteMany({});
  // A backup has no texts of opened messages. The ones that are here belong to the replaced data.
  await db.collection(COLLECTIONS.messageText).deleteMany({});

  let ledger: DeletionLedgerFile | null;
  try {
    ledger = readDeletionLedgerFile(ledgerPath);
  } catch {
    return enterMaintenance(db, "ledger_invalid");
  }
  if (!ledger) {
    return enterMaintenance(db, "ledger_missing");
  }

  const deletedIds = ledger.entries.map((e) => e.accountId);
  const purged = await db
    .collection(COLLECTIONS.mailAccount)
    .deleteMany({ id: { $in: deletedIds } });
  for (const name of ACCOUNT_DATA_COLLECTIONS) {
    await db.collection(name).deleteMany({ account_id: { $in: deletedIds } });
  }

  // The restore replaced the ledger collection with the older copy from the backup.
  for (const entry of ledger.entries) {
    await upsertLedgerRow(db, entry);
  }

  await systemMeta(db).deleteOne({ _id: LEDGER_LOST_MARK });
  return { mode: "reconciled", purgedAccounts: purged.deletedCount };
}

// Stays in system_meta after a restore without a usable ledger. While it exists, the
// database cannot prove that no account was ever disconnected.
const LEDGER_LOST_MARK = "deletion_ledger_lost";

const systemMeta = (db: Db) =>
  db.collection<{ _id: string; version: Int32; updated_at: Date }>(COLLECTIONS.systemMeta);

async function markLedgerLost(db: Db): Promise<void> {
  await systemMeta(db).updateOne(
    { _id: LEDGER_LOST_MARK },
    { $set: { version: new Int32(1), updated_at: new Date() } },
    { upsert: true },
  );
}

const RECONCILE_ATTEMPTS = 3;

/**
 * Runs after mongorestore, also when it failed: a partial restore can revive accounts.
 * Tries again after an error, because until this succeeds the accounts can be active.
 * Each step can safely run more than once.
 */
export async function connectAndReconcile(
  mongoUri: string,
  dbName: string,
  ledgerPath: string,
  restoreSucceeded: boolean,
): Promise<ReconcileResult> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      return await reconcileOnce(mongoUri, dbName, ledgerPath, restoreSucceeded);
    } catch (err) {
      if (attempt >= RECONCILE_ATTEMPTS) {
        throw err;
      }
    }
  }
}

async function reconcileOnce(
  mongoUri: string,
  dbName: string,
  ledgerPath: string,
  restoreSucceeded: boolean,
): Promise<ReconcileResult> {
  // The driver waits 30 seconds for a stalled connection by default.
  const client = new MongoClient(mongoUri, {
    serverSelectionTimeoutMS: 5_000,
    connectTimeoutMS: 5_000,
  });
  try {
    await client.connect();
    const db = client.db(dbName);
    const result = await reconcileRestoredDatabase(db, ledgerPath);
    if (restoreSucceeded) {
      return result;
    }
    // A missing or damaged ledger already paused the accounts. Keep that count.
    return result.mode === "maintenance"
      ? { ...result, reason: "restore_failed" }
      : await enterMaintenance(db, "restore_failed");
  } finally {
    await client.close();
  }
}

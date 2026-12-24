import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Db } from "mongodb";
import { COLLECTIONS } from "./schema.js";

export interface DeletionLedgerEntry {
  readonly accountId: string;
  readonly ownerId: string;
  readonly deletedAt: string;
}

export interface DeletionLedgerFile {
  readonly entries: DeletionLedgerEntry[];
}

export function readDeletionLedgerFile(ledgerPath: string): DeletionLedgerFile | null {
  if (!existsSync(ledgerPath)) {
    return null;
  }
  const raw = readFileSync(ledgerPath, "utf8");
  const parsed = JSON.parse(raw) as DeletionLedgerFile;
  if (!parsed || !Array.isArray(parsed.entries)) {
    throw new Error(`Invalid deletion ledger format: ${ledgerPath}`);
  }
  return parsed;
}

export async function recordAccountDeletion(
  db: Db,
  ledgerPath: string,
  entry: { readonly accountId: string; readonly ownerId: string },
): Promise<void> {
  const now = new Date();
  await db.collection(COLLECTIONS.deletionLedger).updateOne(
    { account_id: entry.accountId },
    {
      $set: {
        account_id: entry.accountId,
        owner_id: entry.ownerId,
        deleted_at: now,
      },
    },
    { upsert: true },
  );

  mkdirSync(dirname(ledgerPath), { recursive: true });
  const existing = readDeletionLedgerFile(ledgerPath) ?? { entries: [] };
  const filtered = existing.entries.filter((e) => e.accountId !== entry.accountId);
  filtered.push({
    accountId: entry.accountId,
    ownerId: entry.ownerId,
    deletedAt: now.toISOString(),
  });
  writeFileSync(ledgerPath, JSON.stringify({ entries: filtered }, null, 2) + "\n", "utf8");
}

export async function reconcileRestoredDatabase(
  db: Db,
  ledgerPath: string,
): Promise<{ readonly mode: "reconciled" | "maintenance"; readonly purgedAccounts: number }> {
  const ledger = readDeletionLedgerFile(ledgerPath);
  if (!ledger) {
    // Fail closed: pause all accounts so no connector runs until owner reconciles.
    await db
      .collection(COLLECTIONS.mailAccount)
      .updateMany({}, { $set: { lifecycle_state: "paused" }, $inc: { generation: 1 } });
    return { mode: "maintenance", purgedAccounts: 0 };
  }

  const deletedIds = ledger.entries.map((e) => e.accountId);
  if (deletedIds.length === 0) {
    return { mode: "reconciled", purgedAccounts: 0 };
  }

  await db.collection(COLLECTIONS.mailAccount).deleteMany({ id: { $in: deletedIds } });
  await db.collection(COLLECTIONS.mailMessage).deleteMany({ account_id: { $in: deletedIds } });
  await db.collection(COLLECTIONS.messageIdentity).deleteMany({ account_id: { $in: deletedIds } });
  await db.collection(COLLECTIONS.syncCheckpoint).deleteMany({ account_id: { $in: deletedIds } });
  await db.collection(COLLECTIONS.syncStage).deleteMany({ account_id: { $in: deletedIds } });

  return { mode: "reconciled", purgedAccounts: deletedIds.length };
}

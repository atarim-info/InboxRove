import type { ClientSession, Db } from "mongodb";
import { recordAccountDeletion } from "./backup.js";
import type { DatabaseConnection } from "./connection.js";
import { findDeletingAccounts } from "./lease.js";
import { findAccount, type MailAccountDoc } from "./mail.js";
import { ownerCollection, type OwnedDoc } from "./owner-collection.js";
import { COLLECTIONS } from "./schema.js";
import { withDbTransaction } from "./transaction.js";

export type LifecycleResult =
  | { readonly status: "ok"; readonly account: MailAccountDoc }
  | { readonly status: "not_found" }
  /** The caller saw an older state of the account. */
  | { readonly status: "stale_generation" };

type LabelChange = Partial<Pick<MailAccountDoc, "label">>;

type Connection = Pick<DatabaseConnection, "client" | "db">;

interface AccountDataDoc extends OwnedDoc {
  readonly account_id: string;
}

// The credential is not here: it goes in the first step, before the rest.
const ACCOUNT_DATA = [
  COLLECTIONS.mailMessage,
  COLLECTIONS.messageIdentity,
  COLLECTIONS.messageText,
  COLLECTIONS.syncCheckpoint,
  COLLECTIONS.syncStage,
] as const;

const NO_LEASE = { lease_id: null, lease_expires_at: null };

const accounts = (db: Db, ownerId: string) =>
  ownerCollection<MailAccountDoc>(db, COLLECTIONS.mailAccount, ownerId);

/** Changes the account only if it has this state and this generation. */
async function changeState(
  db: Db,
  ownerId: string,
  accountId: string,
  generation: number,
  from: MailAccountDoc["lifecycle_state"],
  changes: Partial<MailAccountDoc>,
): Promise<LifecycleResult> {
  // The new generation makes the lease and each running transaction of the worker invalid.
  const changed = await accounts(db, ownerId).findOneAndUpdate(
    { id: accountId, generation, lifecycle_state: from },
    { $set: { ...changes, ...NO_LEASE }, $inc: { generation: 1, fence_revision: 1 } },
    { returnDocument: "after" },
  );
  if (changed) return { status: "ok", account: changed };
  const account = await findAccount(db, ownerId, accountId);
  if (!account || account.lifecycle_state === "deleting") return { status: "not_found" };
  if (account.generation !== generation) return { status: "stale_generation" };
  // The account is in another state, so there is nothing to change.
  return { status: "ok", account };
}

/** Stops the sync. The messages stay in the list. A running job cannot publish any more. */
export function pauseAccount(
  db: Db,
  ownerId: string,
  accountId: string,
  generation: number,
  changes: LabelChange = {},
): Promise<LifecycleResult> {
  return changeState(db, ownerId, accountId, generation, "active", {
    ...changes,
    lifecycle_state: "paused",
    next_due_at: null,
  });
}

/** Starts the sync again at the last published position. */
export function resumeAccount(
  db: Db,
  ownerId: string,
  accountId: string,
  generation: number,
  now: Date,
  changes: LabelChange = {},
): Promise<LifecycleResult> {
  return changeState(db, ownerId, accountId, generation, "paused", {
    ...changes,
    lifecycle_state: "active",
    next_due_at: now,
    resumed_at: now,
  });
}

/**
 * Deletes the account, its password and its mail data from InboxRove. It changes nothing at the
 * mail provider. Returns false if the owner never had such an account.
 *
 * It is complete only when the function returns. If a step fails, the account stays in the state
 * `deleting` without a password, and a second call continues.
 */
export async function disconnectAccount(
  { client, db }: Connection,
  ledgerPath: string,
  ownerId: string,
  accountId: string,
): Promise<boolean> {
  const exists = await withDbTransaction(client, async (session) => {
    const { matchedCount } = await accounts(db, ownerId).updateOne(
      { id: accountId },
      {
        $set: { lifecycle_state: "deleting", next_due_at: null, ...NO_LEASE },
        $inc: { generation: 1, fence_revision: 1 },
      },
      { session },
    );
    await deleteAccountData(db, ownerId, accountId, COLLECTIONS.mailCredential, session);
    return matchedCount > 0;
  });
  if (!exists) return wasDeleted(db, ownerId, accountId);

  // The ledger comes before the deletion. A later restore of a backup then also deletes the
  // account, even if this process stops here.
  await recordAccountDeletion(db, ledgerPath, { ownerId, accountId });
  // No worker can add data any more, because each of its transactions checks the account.
  for (const name of ACCOUNT_DATA) await deleteAccountData(db, ownerId, accountId, name);
  await accounts(db, ownerId).deleteMany({ id: accountId, lifecycle_state: "deleting" });
  return true;
}

/** Completes each disconnect that stopped in the middle. Run it when a process starts. */
export async function finishDisconnects(
  connection: Connection,
  ledgerPath: string,
): Promise<number> {
  const unfinished = await findDeletingAccounts(connection.db);
  for (const { ownerId, accountId } of unfinished) {
    await disconnectAccount(connection, ledgerPath, ownerId, accountId);
  }
  return unfinished.length;
}

/** The ledger lets a repeated request get the same answer as the first one. */
async function wasDeleted(db: Db, ownerId: string, accountId: string): Promise<boolean> {
  const ledger = ownerCollection<AccountDataDoc>(db, COLLECTIONS.deletionLedger, ownerId);
  return (await ledger.findOne({ account_id: accountId })) !== null;
}

async function deleteAccountData(
  db: Db,
  ownerId: string,
  accountId: string,
  name: string,
  session?: ClientSession,
): Promise<void> {
  await ownerCollection<AccountDataDoc>(db, name, ownerId).deleteMany(
    { account_id: accountId },
    { ...(session && { session }) },
  );
}

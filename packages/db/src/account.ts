import { Long, type Db } from "mongodb";
import type { DatabaseConnection } from "./connection.js";
import { writeCredential, type StoredCredential } from "./credential.js";
import { pauseAccount, resumeAccount, type LifecycleResult } from "./lifecycle.js";
import { findAccount, type ImapConfig, type MailAccountDoc } from "./mail.js";
import { ownerCollection } from "./owner-collection.js";
import { COLLECTIONS } from "./schema.js";
import { withDbTransaction } from "./transaction.js";

export interface NewGmailAccount {
  readonly id: string;
  readonly label: string;
}

export interface NewImapAccount {
  readonly id: string;
  readonly label: string;
  readonly config: ImapConfig;
  readonly credential: StoredCredential;
}

const accounts = (db: Db, ownerId: string) =>
  ownerCollection<MailAccountDoc>(db, COLLECTIONS.mailAccount, ownerId);

/** Adds the account and its password in one transaction. The account is due at once. */
export async function createImapAccount(
  { client, db }: Pick<DatabaseConnection, "client" | "db">,
  ownerId: string,
  { id, label, config, credential }: NewImapAccount,
  now: Date,
): Promise<MailAccountDoc> {
  const account: MailAccountDoc = {
    id,
    owner_id: ownerId,
    connector_kind: "imap",
    imap_config: config,
    label,
    lifecycle_state: "active",
    generation: 1,
    fence_revision: 0,
    sync_sequence: Long.ZERO,
    ack_sequence: Long.ZERO,
    created_at: now,
    next_due_at: now,
  };
  await withDbTransaction(client, async (session) => {
    await accounts(db, ownerId).insertOne(account, { session });
    await writeCredential(db, session, ownerId, id, credential);
  });
  return account;
}

/** Adds the account without a credential. It starts after the owner signs in at Google. */
export async function createGmailAccount(
  db: Db,
  ownerId: string,
  { id, label }: NewGmailAccount,
  now: Date,
): Promise<MailAccountDoc> {
  const account: MailAccountDoc = {
    id,
    owner_id: ownerId,
    connector_kind: "gmail",
    label,
    lifecycle_state: "reauthorization_required",
    generation: 1,
    fence_revision: 0,
    sync_sequence: Long.ZERO,
    ack_sequence: Long.ZERO,
    created_at: now,
    next_due_at: null,
  };
  await accounts(db, ownerId).insertOne(account);
  return account;
}

/** Lists the accounts, the oldest first. An account in deletion is not in the list. */
export function listAccounts(db: Db, ownerId: string): Promise<MailAccountDoc[]> {
  return accounts(db, ownerId)
    .find({ lifecycle_state: { $ne: "deleting" } }, { sort: { created_at: 1, id: 1 } })
    .toArray();
}

export interface AccountChanges {
  readonly label?: string | undefined;
  readonly paused?: boolean | undefined;
}

/** Changes the label, and pauses or resumes the account. All changes come in one step. */
export async function updateAccount(
  db: Db,
  ownerId: string,
  accountId: string,
  generation: number,
  { label, paused }: AccountChanges,
  now: Date,
): Promise<LifecycleResult> {
  const labelChange = label === undefined ? {} : { label };
  if (paused !== undefined) {
    const account = await findAccount(db, ownerId, accountId);
    if (paused && account?.lifecycle_state === "active") {
      return pauseAccount(db, ownerId, accountId, generation, labelChange);
    }
    if (!paused && account?.lifecycle_state === "paused") {
      return resumeAccount(db, ownerId, accountId, generation, now, labelChange);
    }
  }
  // A new label does not disturb a running sync, so the generation stays.
  const current = { id: accountId, lifecycle_state: { $ne: "deleting" } } as const;
  const renamed = await accounts(db, ownerId).findOneAndUpdate(
    { ...current, generation },
    { $set: labelChange, $inc: { fence_revision: 1 } },
    { returnDocument: "after" },
  );
  if (renamed) return { status: "ok", account: renamed };
  const exists = await accounts(db, ownerId).findOne(current);
  return { status: exists ? "stale_generation" : "not_found" };
}

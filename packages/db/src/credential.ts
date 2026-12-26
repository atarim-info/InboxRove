import type { ClientSession, Db } from "mongodb";
import type { DatabaseConnection } from "./connection.js";
import { fenceAccount } from "./fence.js";
import type { AccountLease } from "./lease.js";
import type { MailAccountDoc } from "./mail.js";
import { ownerCollection, type OwnedDoc } from "./owner-collection.js";
import { COLLECTIONS } from "./schema.js";
import { withDbTransaction } from "./transaction.js";

/** An encrypted mail password or token. The vault package encrypts and decrypts it. */
export interface StoredCredential {
  readonly keyVersion: number;
  readonly nonce: string;
  readonly ciphertext: string;
}

export interface MailCredentialDoc extends OwnedDoc {
  readonly account_id: string;
  readonly key_version: number;
  readonly nonce: string;
  readonly ciphertext: string;
  readonly updated_at: Date;
}

/** Returns false if the owner has no such account, or if the account is being deleted. */
export async function saveCredential(
  { client, db }: Pick<DatabaseConnection, "client" | "db">,
  ownerId: string,
  accountId: string,
  credential: StoredCredential,
): Promise<boolean> {
  return withDbTransaction(client, async (session) => {
    // This write conflicts with a disconnect that runs at the same time.
    const account = await ownerCollection<MailAccountDoc>(
      db,
      COLLECTIONS.mailAccount,
      ownerId,
    ).updateOne(
      { id: accountId, lifecycle_state: { $ne: "deleting" } },
      { $inc: { fence_revision: 1 } },
      { session },
    );
    if (account.matchedCount === 0) {
      return false;
    }
    await writeCredential(db, session, ownerId, accountId, credential);
    return true;
  });
}

/**
 * Stores a credential that the worker got from the provider. It fails when the job lost its lease,
 * so it never writes over a newer sign-in of the owner.
 */
export async function renewCredential(
  { client, db }: Pick<DatabaseConnection, "client" | "db">,
  lease: AccountLease,
  credential: StoredCredential,
  now: Date,
): Promise<void> {
  await withDbTransaction(client, async (session) => {
    await fenceAccount(db, session, lease, now);
    await writeCredential(db, session, lease.ownerId, lease.accountId, credential);
  });
}

/** The caller must check the account in the same transaction. */
export async function writeCredential(
  db: Db,
  session: ClientSession,
  ownerId: string,
  accountId: string,
  credential: StoredCredential,
): Promise<void> {
  await ownerCollection<MailCredentialDoc>(db, COLLECTIONS.mailCredential, ownerId).updateOne(
    { account_id: accountId },
    {
      $set: {
        key_version: credential.keyVersion,
        nonce: credential.nonce,
        ciphertext: credential.ciphertext,
        updated_at: new Date(),
      },
    },
    { upsert: true, session },
  );
}

export async function findCredential(
  db: Db,
  ownerId: string,
  accountId: string,
): Promise<StoredCredential | null> {
  const doc = await ownerCollection<MailCredentialDoc>(
    db,
    COLLECTIONS.mailCredential,
    ownerId,
  ).findOne({ account_id: accountId });
  return doc ? { keyVersion: doc.key_version, nonce: doc.nonce, ciphertext: doc.ciphertext } : null;
}

import type { Db } from "mongodb";
import type { MailCredentialDoc, StoredCredential } from "./credential.js";
import { COLLECTIONS } from "./schema.js";

export interface AccountCredential extends StoredCredential {
  readonly ownerId: string;
  readonly accountId: string;
}

const credentials = (db: Db) => db.collection<MailCredentialDoc>(COLLECTIONS.mailCredential);

/** Lists the credentials of all owners. Only the key rotation command may use it. */
export async function listAllCredentials(db: Db): Promise<AccountCredential[]> {
  const docs = await credentials(db).find().toArray();
  return docs.map((doc) => ({
    ownerId: doc.owner_id,
    accountId: doc.account_id,
    keyVersion: doc.key_version,
    nonce: doc.nonce,
    ciphertext: doc.ciphertext,
  }));
}

/** Changes a credential only if it is still the one that the caller read. */
export async function replaceCredential(
  db: Db,
  previous: AccountCredential,
  next: StoredCredential,
): Promise<void> {
  await credentials(db).updateOne(
    { owner_id: previous.ownerId, account_id: previous.accountId, nonce: previous.nonce },
    {
      $set: {
        key_version: next.keyVersion,
        nonce: next.nonce,
        ciphertext: next.ciphertext,
        updated_at: new Date(),
      },
    },
  );
}

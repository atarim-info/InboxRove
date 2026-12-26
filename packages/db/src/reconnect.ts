import type { Db } from "mongodb";
import type { DatabaseConnection } from "./connection.js";
import { writeCredential, type StoredCredential } from "./credential.js";
import type { LifecycleResult } from "./lifecycle.js";
import type { MailAccountDoc } from "./mail.js";
import { ownerCollection } from "./owner-collection.js";
import { COLLECTIONS } from "./schema.js";
import { withDbTransaction } from "./transaction.js";

export interface NewSignIn {
  /** Must be the same as in the account. */
  readonly connectorKind: MailAccountDoc["connector_kind"];
  readonly credential: StoredCredential;
  /** Only for an IMAP account. */
  readonly username?: string | undefined;
}

export type ReconnectResult =
  | LifecycleResult
  /** The account has mail, and another user name can be another mailbox. */
  | { readonly status: "username_locked" };

const accounts = (db: Db, ownerId: string) =>
  ownerCollection<MailAccountDoc>(db, COLLECTIONS.mailAccount, ownerId);

/**
 * Stores a new password or a new sign-in code of Google, and starts the account again at the last published position. The new
 * generation stops a running job that still uses the old credential.
 */
export function reconnectAccount(
  { client, db }: Pick<DatabaseConnection, "client" | "db">,
  ownerId: string,
  accountId: string,
  generation: number,
  { connectorKind, credential, username }: NewSignIn,
  now: Date,
): Promise<ReconnectResult> {
  return withDbTransaction(client, async (session) => {
    const account = await accounts(db, ownerId).findOne({ id: accountId }, { session });
    if (account?.connector_kind !== connectorKind || account.lifecycle_state === "deleting") {
      return { status: "not_found" };
    }
    if (account.generation !== generation) return { status: "stale_generation" };
    const config = account.imap_config;
    const isNewName = username !== undefined && username !== config?.username;
    if (isNewName && account.last_success_at) {
      return { status: "username_locked" };
    }
    // The provider asked InboxRove to come back later. A new password does not change this.
    const mustWait = account.health_code === "rate_limited" && account.next_due_at;
    const changed = await accounts(db, ownerId).findOneAndUpdate(
      { id: accountId, generation },
      {
        $set: {
          ...(config && isNewName && { imap_config: { ...config, username } }),
          lifecycle_state: "active",
          resumed_at: now,
          lease_id: null,
          lease_expires_at: null,
          ...(!mustWait && { next_due_at: now, health_code: null, failure_count: 0 }),
        },
        $inc: { generation: 1, fence_revision: 1 },
      },
      { session, returnDocument: "after" },
    );
    if (!changed) return { status: "stale_generation" };
    await writeCredential(db, session, ownerId, accountId, credential);
    return { status: "ok", account: changed };
  });
}

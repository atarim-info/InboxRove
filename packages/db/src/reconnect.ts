import type { Db } from "mongodb";
import type { DatabaseConnection } from "./connection.js";
import { writeCredential, type StoredCredential } from "./credential.js";
import type { LifecycleResult } from "./lifecycle.js";
import { canUseGoogleSignIn, type MailAccountDoc } from "./mail.js";
import { ownerCollection, type OwnedDoc } from "./owner-collection.js";
import { COLLECTIONS } from "./schema.js";
import { withDbTransaction } from "./transaction.js";

export interface NewSignIn {
  /** The same as in the account, or "gmail" for an IMAP account of Google. */
  readonly connectorKind: MailAccountDoc["connector_kind"];
  /** Without it, the stored one stays. A new connector kind always needs it. */
  readonly credential?: StoredCredential | undefined;
  /** Only for an IMAP account. */
  readonly username?: string | undefined;
}

export type ReconnectResult =
  | LifecycleResult
  /** The account has mail, and another user name can be another mailbox. */
  | { readonly status: "username_locked" };

const MAX_LABEL_LENGTH = 100;

const accounts = (db: Db, ownerId: string) =>
  ownerCollection<MailAccountDoc>(db, COLLECTIONS.mailAccount, ownerId);

/**
 * Stores a new password, user name or sign-in code of Google, and starts the account again at the last
 * published position. The new generation stops a running job that still uses the old credential.
 *
 * With a sign-in code, an IMAP account of Google becomes a Gmail account. The Gmail API has other
 * message keys, so the next pass is a baseline. Until it is complete, the old messages stay.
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
    if (!account || account.lifecycle_state === "deleting") return { status: "not_found" };
    const isNewKind = account.connector_kind !== connectorKind;
    if (isNewKind && !(connectorKind === "gmail" && canUseGoogleSignIn(account))) {
      return { status: "not_found" };
    }
    if (account.generation !== generation) return { status: "stale_generation" };
    if (isNewKind && !credential) throw new Error("The new connector kind has no credential");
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
          connector_kind: connectorKind,
          ...(config && isNewName && { imap_config: { ...config, username } }),
          // The name in the list is often the user name. Then it must not show the old one.
          ...(isNewName &&
            account.label === config?.username &&
            username.length <= MAX_LABEL_LENGTH && { label: username }),
          lifecycle_state: "active",
          resumed_at: now,
          lease_id: null,
          lease_expires_at: null,
          ...(!mustWait && { next_due_at: now, health_code: null, failure_count: 0 }),
        },
        ...(isNewKind && { $unset: { imap_config: "" } }),
        $inc: { generation: 1, fence_revision: 1 },
      },
      { session, returnDocument: "after" },
    );
    if (!changed) return { status: "stale_generation" };
    if (isNewKind) {
      for (const name of [COLLECTIONS.syncCheckpoint, COLLECTIONS.syncStage]) {
        await ownerCollection<OwnedDoc & { readonly account_id: string }>(
          db,
          name,
          ownerId,
        ).deleteMany({ account_id: accountId }, { session });
      }
    }
    if (credential) await writeCredential(db, session, ownerId, accountId, credential);
    return { status: "ok", account: changed };
  });
}

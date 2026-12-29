import type { HealthCode } from "@inboxrove/connector-contract";
import type { Db, Long, WithId } from "mongodb";
import { ownerCollection, type OwnedDoc } from "./owner-collection.js";
import { COLLECTIONS } from "./schema.js";

/** The settings of an IMAP account. The password is only in `mail_credential`. */
export interface ImapConfig {
  readonly host: string;
  readonly port: number;
  readonly username: string;
}

export interface MailAccountDoc extends OwnedDoc {
  readonly id: string;
  readonly connector_kind: "imap" | "gmail";
  readonly imap_config?: ImapConfig;
  readonly label: string;
  readonly lifecycle_state: "active" | "paused" | "reauthorization_required" | "deleting";
  readonly generation: number;
  readonly fence_revision: number;
  readonly sync_sequence: Long;
  readonly ack_sequence: Long;
  /** The last sequence that a new-mail alert covers. */
  readonly alerted_sequence?: Long;
  readonly created_at?: Date;
  /** The end of the last pause. */
  readonly resumed_at?: Date;
  /** The last alert that this account stopped. */
  readonly stopped_alert_at?: Date;
  /** True until the owner gets the alert that the account works again. */
  readonly is_stopped_alert_open?: boolean;
  readonly next_due_at?: Date | null;
  readonly last_success_at?: Date | null;
  /** Why the last pass failed, or null after a complete pass. */
  readonly health_code?: HealthCode | null;
  /** The number of failures since the last complete pass. */
  readonly failure_count?: number;
  /** True when the window has more messages than InboxRove keeps. */
  readonly is_truncated?: boolean;
  readonly lease_id?: string | null;
  readonly lease_expires_at?: Date | null;
}

/** The IMAP servers of Gmail and Google Workspace. */
const GOOGLE_IMAP_HOSTS: readonly string[] = ["imap.gmail.com", "imap.googlemail.com"];

/** True if the Gmail API can read this mailbox: the account uses it already, or can change to it. */
export function canUseGoogleSignIn({
  connector_kind: kind,
  imap_config: config,
}: Pick<MailAccountDoc, "connector_kind" | "imap_config">): boolean {
  return kind === "gmail" || (config !== undefined && GOOGLE_IMAP_HOSTS.includes(config.host));
}

export interface MailMessageDoc extends OwnedDoc {
  readonly id: string;
  readonly account_id: string;
  readonly source_epoch: string;
  readonly source_key: string;
  readonly received_at: Date;
  readonly first_observed_at: Date;
  readonly from: string;
  readonly to: string;
  readonly subject: string;
  readonly snippet?: string;
  readonly date_is_fallback?: boolean;
  readonly message_id?: string;
  readonly external_url?: string;
  readonly unread: boolean;
  /** The star of the owner. It is only in InboxRove, and the provider never gets it. */
  readonly is_important?: boolean;
  readonly first_seen_sequence: Long;
}

// These functions return null for a missing ID and for an ID of another owner.
// The caller cannot see the difference, so the API sends the same 404 for both.

export function findAccount(
  db: Db,
  ownerId: string,
  accountId: string,
): Promise<WithId<MailAccountDoc> | null> {
  return ownerCollection<MailAccountDoc>(db, COLLECTIONS.mailAccount, ownerId).findOne({
    id: accountId,
  });
}

/** Adds or removes the star. It changes nothing at the provider. */
export function markImportant(
  db: Db,
  ownerId: string,
  messageId: string,
  isImportant: boolean,
): Promise<WithId<MailMessageDoc> | null> {
  return ownerCollection<MailMessageDoc>(db, COLLECTIONS.mailMessage, ownerId).findOneAndUpdate(
    { id: messageId },
    { $set: { is_important: isImportant } },
    { returnDocument: "after" },
  );
}

export function findMessage(
  db: Db,
  ownerId: string,
  messageId: string,
): Promise<WithId<MailMessageDoc> | null> {
  return ownerCollection<MailMessageDoc>(db, COLLECTIONS.mailMessage, ownerId).findOne({
    id: messageId,
  });
}

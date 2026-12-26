import type { Db } from "mongodb";
import { findAccount, type MailAccountDoc } from "./mail.js";
import { ownerCollection } from "./owner-collection.js";
import { COLLECTIONS } from "./schema.js";

/**
 * Two requests can come together, and the one with the earlier time can be the second. It must
 * not make the account due again.
 */
const SAME_MOMENT_MS = 1_000;

export type RefreshResult = "scheduled" | "already_scheduled" | "not_active" | "not_found";

/** Makes the account due now. An account that is due already, or that syncs now, stays as it is. */
export async function requestRefresh(
  db: Db,
  ownerId: string,
  accountId: string,
  now: Date,
): Promise<RefreshResult> {
  const { matchedCount } = await ownerCollection<MailAccountDoc>(
    db,
    COLLECTIONS.mailAccount,
    ownerId,
  ).updateOne(
    {
      id: accountId,
      lifecycle_state: "active",
      next_due_at: { $not: { $lte: new Date(now.getTime() + SAME_MOMENT_MS) } },
      $or: [{ lease_id: null }, { lease_expires_at: { $lte: now } }],
      // The provider asked InboxRove to come back later. An owner must not go around this.
      health_code: { $ne: "rate_limited" },
    },
    { $set: { next_due_at: now } },
  );
  if (matchedCount === 1) return "scheduled";
  const account = await findAccount(db, ownerId, accountId);
  if (!account || account.lifecycle_state === "deleting") return "not_found";
  return account.lifecycle_state === "active" ? "already_scheduled" : "not_active";
}

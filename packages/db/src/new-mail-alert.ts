import type { Db } from "mongodb";
import { findAccount, type MailAccountDoc, type MailMessageDoc } from "./mail.js";
import { ownerCollection } from "./owner-collection.js";
import { COLLECTIONS } from "./schema.js";

/**
 * Returns the number of messages for a new-mail alert, or 0 for no alert. Call it after each pass.
 *
 * The account remembers the sequence of the last alert, so no message is in two alerts. If the
 * worker stops after a publication, the next pass makes the alert. A baseline acknowledges all its
 * messages, so it is silent here too.
 */
export async function claimNewMailAlert(
  db: Db,
  ownerId: string,
  accountId: string,
): Promise<number> {
  const account = await findAccount(db, ownerId, accountId);
  if (account?.lifecycle_state !== "active") return 0;
  const { sync_sequence, ack_sequence, alerted_sequence } = account;
  const from = alerted_sequence?.greaterThan(ack_sequence) ? alerted_sequence : ack_sequence;
  if (from.greaterThanOrEqual(sync_sequence)) return 0;

  const count = await ownerCollection<MailMessageDoc>(
    db,
    COLLECTIONS.mailMessage,
    ownerId,
  ).countDocuments({
    account_id: accountId,
    first_seen_sequence: { $gt: from, $lte: sync_sequence },
  });
  if (count === 0) return 0;
  // Only one worker can do this step for one sequence.
  const { matchedCount } = await ownerCollection<MailAccountDoc>(
    db,
    COLLECTIONS.mailAccount,
    ownerId,
  ).updateOne(
    {
      id: accountId,
      $or: [{ alerted_sequence: { $exists: false } }, { alerted_sequence: { $lt: sync_sequence } }],
    },
    { $set: { alerted_sequence: sync_sequence } },
  );
  return matchedCount === 1 ? count : 0;
}

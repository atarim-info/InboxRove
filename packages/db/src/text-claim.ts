import type { Db } from "mongodb";
import { TEXT_CLAIM_MS, type MessageTextDoc, type TextClaim } from "./message-text.js";
import { COLLECTIONS } from "./schema.js";

/**
 * Takes the oldest request for a text, of all owners. Returns null if there is none. The worker
 * works for all owners, so this query has no owner filter. Each later step uses the owner from
 * the request.
 */
export async function claimTextRequest(db: Db, now: Date): Promise<TextClaim | null> {
  const doc = await db.collection<MessageTextDoc>(COLLECTIONS.messageText).findOneAndUpdate(
    {
      expires_at: { $gt: now },
      $or: [
        { status: "waiting" },
        { status: "reading", claimed_at: { $lte: new Date(now.getTime() - TEXT_CLAIM_MS) } },
      ],
    },
    { $set: { status: "reading", claimed_at: now } },
    { sort: { requested_at: 1 } },
  );
  if (!doc) return null;
  const { owner_id, account_id, message_id } = doc;
  return { owner_id, account_id, message_id, claimed_at: now };
}

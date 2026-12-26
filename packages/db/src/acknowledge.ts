import type { Db } from "mongodb";
import { decodeInt64 } from "./int64.js";
import type { LifecycleResult } from "./lifecycle.js";
import { findAccount, type MailAccountDoc } from "./mail.js";
import { ownerCollection } from "./owner-collection.js";
import { COLLECTIONS } from "./schema.js";

/** The state of an account that the owner saw. */
export interface SeenState {
  readonly generation: number;
  /** A 64-bit number as a text. */
  readonly sequence: string;
}

/**
 * Acknowledges all messages of the account, up to the state that the owner saw. An older state
 * changes nothing, so an old browser tab cannot bring a count back.
 */
export async function acknowledgeAccount(
  db: Db,
  ownerId: string,
  accountId: string,
  { generation, sequence: sequenceText }: SeenState,
): Promise<LifecycleResult> {
  const sequence = decodeInt64(sequenceText);
  const account = await ownerCollection<MailAccountDoc>(
    db,
    COLLECTIONS.mailAccount,
    ownerId,
  ).findOneAndUpdate(
    {
      id: accountId,
      generation,
      lifecycle_state: { $ne: "deleting" },
      // After a restore of a backup, the account can be behind the state that the owner saw.
      sync_sequence: { $gte: sequence },
    },
    { $max: { ack_sequence: sequence } },
    { returnDocument: "after" },
  );
  if (account) return { status: "ok", account };
  const current = await findAccount(db, ownerId, accountId);
  const exists = current !== null && current.lifecycle_state !== "deleting";
  return { status: exists ? "stale_generation" : "not_found" };
}

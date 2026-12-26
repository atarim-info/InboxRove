import type { ClientSession, Db } from "mongodb";
import { leaseFilter, type AccountLease } from "./lease.js";
import type { MailAccountDoc } from "./mail.js";
import { ownerCollection } from "./owner-collection.js";
import { COLLECTIONS } from "./schema.js";

/** Another worker, a pause, a reconnect or a disconnect ended the lease of this job. */
export class LeaseLostError extends Error {
  constructor() {
    super("The lease of this account is not valid any more");
    this.name = "LeaseLostError";
  }
}

/**
 * Each transaction of a sync job must call this function first. The write to the account makes
 * a pause, a disconnect or a new lease at the same time conflict with the transaction. A read
 * alone does not do that.
 */
export async function fenceAccount(
  db: Db,
  session: ClientSession,
  lease: AccountLease,
  now: Date,
): Promise<void> {
  const { matchedCount } = await ownerCollection<MailAccountDoc>(
    db,
    COLLECTIONS.mailAccount,
    lease.ownerId,
  ).updateOne(leaseFilter(lease, now), { $inc: { fence_revision: 1 } }, { session });
  if (matchedCount === 0) throw new LeaseLostError();
}

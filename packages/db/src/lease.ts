import { randomUUID } from "node:crypto";
import type { Db, Filter } from "mongodb";
import type { MailAccountDoc } from "./mail.js";
import { COLLECTIONS } from "./schema.js";

export const LEASE_MS = 120_000;

/** The right to sync one account for a limited time. Only one worker can have it. */
export interface AccountLease {
  readonly accountId: string;
  readonly ownerId: string;
  readonly connectorKind: MailAccountDoc["connector_kind"];
  /** The lease is valid only for this generation of the account. */
  readonly generation: number;
  readonly leaseId: string;
  /** The due time that this job serves. */
  readonly dueAt: Date;
  readonly expiresAt: Date;
}

const accounts = (db: Db) => db.collection<MailAccountDoc>(COLLECTIONS.mailAccount);
const expiryAfter = (now: Date): Date => new Date(now.getTime() + LEASE_MS);

/** Finds the account only while this lease is valid. Every write of a job must use it. */
export function leaseFilter(lease: AccountLease, now: Date): Filter<MailAccountDoc> {
  return {
    id: lease.accountId,
    owner_id: lease.ownerId,
    lifecycle_state: "active",
    generation: lease.generation,
    lease_id: lease.leaseId,
    lease_expires_at: { $gt: now },
  };
}

/**
 * Takes the account that waits longest, of all owners. Returns null if no account is due.
 * The worker works for all owners, so this query has no owner filter. Each later step uses the
 * owner from the lease.
 */
export async function claimDueAccount(db: Db, now: Date): Promise<AccountLease | null> {
  const leaseId = randomUUID();
  const expiresAt = expiryAfter(now);
  const account = await accounts(db).findOneAndUpdate(
    {
      lifecycle_state: "active",
      next_due_at: { $lte: now },
      $or: [{ lease_id: null }, { lease_expires_at: { $lte: now } }],
    },
    { $set: { lease_id: leaseId, lease_expires_at: expiresAt } },
    { sort: { next_due_at: 1 }, returnDocument: "after" },
  );
  if (!account?.next_due_at) return null;
  return {
    accountId: account.id,
    ownerId: account.owner_id,
    connectorKind: account.connector_kind,
    generation: account.generation,
    leaseId,
    dueAt: account.next_due_at,
    expiresAt,
  };
}

/** Returns the new expiry time, or null if the lease is not valid any more. */
export async function renewLease(db: Db, lease: AccountLease, now: Date): Promise<Date | null> {
  const expiresAt = expiryAfter(now);
  const { matchedCount } = await accounts(db).updateOne(leaseFilter(lease, now), {
    $set: { lease_expires_at: expiresAt },
  });
  return matchedCount === 1 ? expiresAt : null;
}

/** Ends the lease. A due time that the owner set during the job stays. */
export async function releaseLease(db: Db, lease: AccountLease, nextDueAt: Date): Promise<void> {
  await accounts(db).updateOne(
    { id: lease.accountId, owner_id: lease.ownerId, lease_id: lease.leaseId },
    [
      {
        $set: {
          lease_id: null,
          lease_expires_at: null,
          next_due_at: {
            $cond: [{ $eq: ["$next_due_at", lease.dueAt] }, nextDueAt, "$next_due_at"],
          },
        },
      },
    ],
  );
}

/** Finds the accounts of all owners whose disconnect did not end. */
export async function findDeletingAccounts(
  db: Db,
): Promise<{ readonly ownerId: string; readonly accountId: string }[]> {
  const found = await accounts(db).find({ lifecycle_state: "deleting" }).toArray();
  return found.map(({ owner_id, id }) => ({ ownerId: owner_id, accountId: id }));
}

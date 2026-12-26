import type { HealthCode } from "@inboxrove/connector-contract";
import type { Db } from "mongodb";
import { LeaseLostError } from "./fence.js";
import { leaseFilter, type AccountLease } from "./lease.js";
import type { MailAccountDoc } from "./mail.js";
import { ownerCollection } from "./owner-collection.js";
import { COLLECTIONS } from "./schema.js";

/** Three normal intervals. After this time without a complete pass, the messages can be old. */
const STALE_AFTER_MS = 15 * 60_000;

export interface AccountHealth {
  readonly status: "syncing" | "healthy" | "failed";
  readonly code: HealthCode | null;
  /** True when the messages in the list can be too old. */
  readonly isStale: boolean;
}

/** See the diagram in docs/sync.md. */
export function describeHealth(
  account: Pick<MailAccountDoc, "health_code" | "last_success_at">,
  now: Date,
): AccountHealth {
  const code = account.health_code ?? null;
  const lastSuccess = account.last_success_at?.getTime();
  // Before the first pass, there are no messages that can be too old.
  const isOld = lastSuccess !== undefined && now.getTime() - lastSuccess > STALE_AFTER_MS;
  return {
    status: code ? "failed" : lastSuccess === undefined ? "syncing" : "healthy",
    code,
    isStale: code !== null || isOld,
  };
}

/**
 * Records that a pass failed. Returns the number of failures since the last complete pass.
 * After a refused sign-in, the account stops until the owner gives a new password.
 */
export async function recordSyncFailure(
  db: Db,
  lease: AccountLease,
  code: HealthCode,
  now: Date,
): Promise<number> {
  const account = await ownerCollection<MailAccountDoc>(
    db,
    COLLECTIONS.mailAccount,
    lease.ownerId,
  ).findOneAndUpdate(
    leaseFilter(lease, now),
    {
      $inc: { fence_revision: 1, failure_count: 1 },
      $set: {
        health_code: code,
        ...(code === "auth_failed" && {
          lifecycle_state: "reauthorization_required" as const,
          next_due_at: null,
          lease_id: null,
          lease_expires_at: null,
        }),
      },
    },
    { returnDocument: "after" },
  );
  if (!account) throw new LeaseLostError();
  return account.failure_count ?? 1;
}

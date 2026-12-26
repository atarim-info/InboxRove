import type { Db } from "mongodb";
import type { MailAccountDoc } from "./mail.js";
import type { MessageIdentityDoc } from "./publish.js";
import { COLLECTIONS } from "./schema.js";

/** InboxRove must show a new message in this time. */
export const FRESHNESS_LIMIT_MS = 7 * 60_000;

/** One message that arrived after the first sync of its account. */
export interface Arrival {
  readonly receivedAt: Date;
  readonly firstSeenAt: Date;
  /** The mail server. */
  readonly source: string;
  /** Set when the checks before the one that found the message failed. */
  readonly problem: string | null;
}

export interface FreshnessGroup {
  readonly count: number;
  readonly onTimeCount: number;
  /** From 0 to 1, or null without messages. */
  readonly onTimeShare: number | null;
  readonly medianDelayMs: number | null;
  readonly p95DelayMs: number | null;
  readonly maxDelayMs: number | null;
}

export interface FreshnessReport {
  /** The messages that came while the checks worked. The target is only for these. */
  readonly healthy: FreshnessGroup;
  readonly healthyBySource: ReadonlyMap<string, FreshnessGroup>;
  /** The messages after failed checks, by the health code, for example `rate_limited`. */
  readonly byProblem: ReadonlyMap<string, FreshnessGroup>;
}

/**
 * Finds the messages that the providers received in this period, for all owners. The messages of
 * a first sync are not here, because InboxRove did not watch the account when they came.
 *
 * The period must end `FRESHNESS_LIMIT_MS` before now. Without this, a message that is late but
 * not yet found makes the result too good.
 */
export async function findArrivals(db: Db, from: Date, to: Date): Promise<Arrival[]> {
  const accounts = await db
    .collection<MailAccountDoc>(COLLECTIONS.mailAccount)
    .find({}, { projection: { id: 1, imap_config: 1 } })
    .toArray();
  const sources = new Map(accounts.map((account) => [account.id, account.imap_config?.host]));
  const identities = await db
    .collection<MessageIdentityDoc>(COLLECTIONS.messageIdentity)
    .find({ received_at: { $gte: from, $lt: to }, is_baseline: false })
    .toArray();
  return identities.flatMap((doc) =>
    doc.received_at
      ? [
          {
            receivedAt: doc.received_at,
            firstSeenAt: doc.first_observed_at,
            source: sources.get(doc.account_id) ?? "unknown",
            problem: doc.problem_code ?? null,
          },
        ]
      : [],
  );
}

export function calculateFreshness(arrivals: readonly Arrival[]): FreshnessReport {
  const healthy = arrivals.filter(({ problem }) => problem === null);
  const failed = arrivals.filter(({ problem }) => problem !== null);
  return {
    healthy: describeGroup(healthy),
    healthyBySource: groupBy(healthy, ({ source }) => source),
    byProblem: groupBy(failed, ({ problem }) => problem ?? ""),
  };
}

function groupBy(
  arrivals: readonly Arrival[],
  keyOf: (arrival: Arrival) => string,
): ReadonlyMap<string, FreshnessGroup> {
  const groups = new Map<string, Arrival[]>();
  for (const arrival of arrivals) {
    const key = keyOf(arrival);
    groups.set(key, [...(groups.get(key) ?? []), arrival]);
  }
  return new Map([...groups].sort().map(([key, group]) => [key, describeGroup(group)]));
}

function describeGroup(arrivals: readonly Arrival[]): FreshnessGroup {
  const delays = arrivals
    // The clock of the provider can be a little ahead.
    .map(({ receivedAt, firstSeenAt }) => Math.max(0, firstSeenAt.getTime() - receivedAt.getTime()))
    .sort((a, b) => a - b);
  // The smallest value that at least this share of the messages does not exceed.
  const percentile = (share: number) => delays[Math.ceil(delays.length * share) - 1] ?? null;
  const onTimeCount = delays.filter((delay) => delay <= FRESHNESS_LIMIT_MS).length;
  return {
    count: delays.length,
    onTimeCount,
    onTimeShare: delays.length === 0 ? null : onTimeCount / delays.length,
    medianDelayMs: percentile(0.5),
    p95DelayMs: percentile(0.95),
    maxDelayMs: delays.at(-1) ?? null,
  };
}

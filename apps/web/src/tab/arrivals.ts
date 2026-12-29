import type { AccountCounts } from "../messages/load-messages.js";

export interface Arrival {
  readonly accountId: string;
  readonly count: number;
}

/** Returns how many new messages each account got between two states. */
export function findArrivals(
  before: readonly AccountCounts[],
  after: readonly AccountCounts[],
): Arrival[] {
  const old = new Map(before.map(({ accountId, newCount }) => [accountId, newCount]));
  return after.flatMap(({ accountId, newCount }) => {
    const count = newCount - (old.get(accountId) ?? 0);
    return count > 0 ? [{ accountId, count }] : [];
  });
}

/** For example "3 in Work, 1 in Home". */
export const arrivalText = (
  arrivals: readonly Arrival[],
  labels: ReadonlyMap<string, string>,
): string =>
  arrivals
    .map(({ accountId, count }) => `${count} in ${labels.get(accountId) ?? "another mailbox"}`)
    .join(", ");

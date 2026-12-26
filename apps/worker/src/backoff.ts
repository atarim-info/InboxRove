const SECOND_MS = 1_000;
const MINUTE_MS = 60 * SECOND_MS;
const FIRST_DELAY_MS = 30 * SECOND_MS;
const MAX_DELAY_MS = 30 * MINUTE_MS;
/** A false value from a provider must not stop an account for a longer time. */
const MAX_PROVIDER_DELAY_MS = 24 * 60 * MINUTE_MS;

/**
 * Returns the time before the next try. The time doubles after each failure in a row, from
 * 30 seconds to 30 minutes. A random part spreads the accounts, so that they do not all come
 * back at the same moment. A longer time from the provider wins.
 */
export function retryDelayMs(
  failureCount: number,
  retryAfterMs = 0,
  random: () => number = Math.random,
): number {
  const longest = Math.min(MAX_DELAY_MS, FIRST_DELAY_MS * 2 ** failureCount);
  const shortest = longest / 2;
  const delay = shortest + random() * (longest - shortest);
  return Math.max(delay, Math.min(retryAfterMs, MAX_PROVIDER_DELAY_MS));
}

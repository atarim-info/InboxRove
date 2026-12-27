import { setTimeout as sleep } from "node:timers/promises";

export interface PaceOptions {
  /** This many requests can go at once after a quiet time. */
  readonly burst: number;
  readonly perMinute: number;
}

/**
 * Google permits 6,000 units each minute for one user, and one read of a message costs 20 units.
 * That is 300 messages. This pace needs 280 at most, so the other requests also have a place.
 */
export const MESSAGE_PACE: PaceOptions = { burst: 40, perMinute: 240 };

const MINUTE_MS = 60_000;

/** Lets requests start only at a permitted speed. */
export class RequestPace {
  private readonly intervalMs: number;
  private readonly burstMs: number;
  /** When all requests until now fit in the permitted speed. */
  private paidUntil = 0;

  constructor({ burst, perMinute }: PaceOptions) {
    this.intervalMs = MINUTE_MS / perMinute;
    this.burstMs = (burst - 1) * this.intervalMs;
  }

  /** Waits for the turn of the next request. It rejects when the signal stops the wait. */
  async wait(signal: AbortSignal): Promise<void> {
    signal.throwIfAborted();
    const now = performance.now();
    const turn = Math.max(this.paidUntil, now);
    this.paidUntil = turn + this.intervalMs;
    const delayMs = turn - this.burstMs - now;
    if (delayMs > 0) await sleep(delayMs, undefined, { signal });
  }
}

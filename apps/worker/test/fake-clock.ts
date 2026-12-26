import type { Clock } from "../src/clock.js";

interface Sleeper {
  readonly wakeAt: number;
  readonly wake: () => void;
}

/** Lets all promises that are ready continue. */
export const settle = async (): Promise<void> => {
  for (let turn = 0; turn < 5; turn += 1) await new Promise((resolve) => setImmediate(resolve));
};

/** A clock that moves only when the test moves it. */
export class FakeClock implements Clock {
  private time = new Date("2026-12-26T12:00:00.000Z").getTime();
  private readonly sleepers = new Set<Sleeper>();

  now(): Date {
    return new Date(this.time);
  }

  sleep(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      if (signal?.aborted) return resolve();
      const end = (): void => {
        this.sleepers.delete(sleeper);
        signal?.removeEventListener("abort", end);
        resolve();
      };
      const sleeper = { wakeAt: this.time + ms, wake: end };
      this.sleepers.add(sleeper);
      signal?.addEventListener("abort", end);
    });
  }

  /** Moves the time, and stops at each moment when something wakes. */
  async advance(ms: number): Promise<void> {
    const end = this.time + ms;
    await settle();
    for (;;) {
      const next = Math.min(...[...this.sleepers].map(({ wakeAt }) => wakeAt));
      if (next > end) break;
      this.time = Math.max(this.time, next);
      for (const sleeper of [...this.sleepers]) if (sleeper.wakeAt <= this.time) sleeper.wake();
      await settle();
    }
    this.time = end;
  }
}

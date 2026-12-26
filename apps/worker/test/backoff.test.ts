import { describe, expect, it } from "vitest";
import { retryDelayMs } from "../src/backoff.js";

const SECOND = 1_000;
const MINUTE = 60 * SECOND;

describe("retryDelayMs", () => {
  it.each([
    [1, 30 * SECOND, MINUTE],
    [2, MINUTE, 2 * MINUTE],
    [3, 2 * MINUTE, 4 * MINUTE],
    [5, 8 * MINUTE, 16 * MINUTE],
    [6, 15 * MINUTE, 30 * MINUTE],
    [1_000, 15 * MINUTE, 30 * MINUTE],
  ])("waits longer after failure %d", (count, shortest, longest) => {
    expect(retryDelayMs(count, undefined, () => 0)).toBe(shortest);
    expect(retryDelayMs(count, undefined, () => 0.999_999_9)).toBeCloseTo(longest, -2);
  });

  it("waits as long as the provider asks, but not longer than one day", () => {
    expect(retryDelayMs(1, 45 * MINUTE, () => 0)).toBe(45 * MINUTE);
    expect(retryDelayMs(1, SECOND, () => 0)).toBe(30 * SECOND);
    expect(retryDelayMs(1, 1e12, () => 0)).toBe(24 * 60 * MINUTE);
  });
});

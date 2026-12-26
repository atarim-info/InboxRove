import { describe, expect, it } from "vitest";
import { describeHealth } from "../src/index.js";

const NOW = new Date("2026-12-26T12:00:00.000Z");
const minutesAgo = (minutes: number): Date => new Date(NOW.getTime() - minutes * 60_000);

describe("describeHealth", () => {
  it.each([
    ["before the first pass", {}, { status: "syncing", code: null, isStale: false }],
    [
      "after a pass",
      { last_success_at: minutesAgo(5), health_code: null },
      { status: "healthy", code: null, isStale: false },
    ],
    [
      "if no pass was complete for a long time",
      { last_success_at: minutesAgo(16) },
      { status: "healthy", code: null, isStale: true },
    ],
    [
      "after a failure",
      { last_success_at: minutesAgo(1), health_code: "timeout" as const },
      { status: "failed", code: "timeout", isStale: true },
    ],
    [
      "if the first pass failed",
      { health_code: "auth_failed" as const },
      { status: "failed", code: "auth_failed", isStale: true },
    ],
  ])("%s", (_name, account, expected) => {
    expect(describeHealth(account, NOW)).toEqual(expected);
  });
});

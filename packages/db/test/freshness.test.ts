import { describe, expect, it } from "vitest";
import { calculateFreshness, type Arrival } from "../src/freshness.js";

const RECEIVED = new Date("2026-01-05T10:00:00Z");
const MINUTE = 60_000;

const arrival = (delayMinutes: number, fields: Partial<Arrival> = {}): Arrival => ({
  receivedAt: RECEIVED,
  firstSeenAt: new Date(RECEIVED.getTime() + delayMinutes * MINUTE),
  source: "imap.example.test",
  problem: null,
  ...fields,
});

describe("calculateFreshness", () => {
  it("counts seven minutes as on time, and one millisecond more as late", () => {
    const { healthy } = calculateFreshness([arrival(7), arrival(7 + 1 / MINUTE)]);
    expect(healthy).toMatchObject({ count: 2, onTimeCount: 1, onTimeShare: 0.5 });
  });

  it("gives the median, the 95% value and the longest delay", () => {
    const delays = Array.from({ length: 20 }, (_, index) => 20 - index);
    expect(calculateFreshness(delays.map((delay) => arrival(delay))).healthy).toEqual({
      count: 20,
      onTimeCount: 7,
      onTimeShare: 0.35,
      medianDelayMs: 10 * MINUTE,
      p95DelayMs: 19 * MINUTE,
      maxDelayMs: 20 * MINUTE,
    });
  });

  it("shows the messages after throttling and after an outage apart", () => {
    const report = calculateFreshness([
      arrival(3),
      arrival(40, { problem: "rate_limited" }),
      arrival(90, { problem: "unavailable" }),
      arrival(2, { problem: "unavailable" }),
    ]);
    expect(report.healthy).toMatchObject({ count: 1, onTimeShare: 1, maxDelayMs: 3 * MINUTE });
    expect([...report.byProblem.keys()]).toEqual(["rate_limited", "unavailable"]);
    expect(report.byProblem.get("unavailable")).toMatchObject({ count: 2, onTimeCount: 1 });
  });

  it("shows each mail server", () => {
    const { healthyBySource } = calculateFreshness([
      arrival(1, { source: "b.example.test" }),
      arrival(9, { source: "a.example.test" }),
    ]);
    expect([...healthyBySource].map(([source, { onTimeCount }]) => [source, onTimeCount])).toEqual([
      ["a.example.test", 0],
      ["b.example.test", 1],
    ]);
  });

  it("does not give a negative delay when the clock of the provider is ahead", () => {
    expect(calculateFreshness([arrival(-1)]).healthy).toMatchObject({
      onTimeCount: 1,
      maxDelayMs: 0,
    });
  });

  it("gives no share without messages", () => {
    expect(calculateFreshness([]).healthy).toEqual({
      count: 0,
      onTimeCount: 0,
      onTimeShare: null,
      medianDelayMs: null,
      p95DelayMs: null,
      maxDelayMs: null,
    });
  });
});

import { describe, expect, it } from "vitest";
import { MESSAGE_PACE, RequestPace } from "../src/request-pace.js";

describe("RequestPace", () => {
  it("lets the first requests go at once, and the next ones at the permitted speed", async () => {
    // One request each 20 ms.
    const pace = new RequestPace({ burst: 3, perMinute: 3_000 });
    const { signal } = new AbortController();
    const start = performance.now();
    const times = await Promise.all(
      Array.from({ length: 8 }, async () => {
        await pace.wait(signal);
        return performance.now() - start;
      }),
    );
    expect(times[2]).toBeLessThan(15);
    // A timer can be about one millisecond early.
    expect(times[3]).toBeGreaterThan(18);
    expect(times[7]).toBeGreaterThan(98);
  });

  it("stops the wait when the owner or the time limit stops the pass", async () => {
    const pace = new RequestPace({ burst: 1, perMinute: 1 });
    const controller = new AbortController();
    await pace.wait(controller.signal);
    const waiting = pace.wait(controller.signal);
    controller.abort();
    await expect(waiting).rejects.toMatchObject({ name: "AbortError" });
  });

  it("stays below the limit of Google in each minute", () => {
    const UNITS_PER_MESSAGE = 20;
    const UNITS_PER_MINUTE = 6_000;
    const { burst, perMinute } = MESSAGE_PACE;
    expect((burst + perMinute) * UNITS_PER_MESSAGE).toBeLessThan(UNITS_PER_MINUTE);
  });
});

import { describe, expect, it } from "vitest";
import { ConnectionLimiter, PROVIDER_PRESETS } from "../src/index.js";

const tick = () => new Promise((resolve) => setImmediate(resolve));

/** Counts the connections that are open at the same time. */
function connectionCounter() {
  let open = 0;
  const counter = {
    highest: 0,
    connect: async (): Promise<void> => {
      open += 1;
      counter.highest = Math.max(counter.highest, open);
      await tick();
      open -= 1;
    },
  };
  return counter;
}

describe("ConnectionLimiter", () => {
  it.each(PROVIDER_PRESETS)(
    "never opens more connections for one $name account than the preset permits",
    async ({ maxConnections }) => {
      const limiter = new ConnectionLimiter();
      const counter = connectionCounter();
      await Promise.all(
        Array.from({ length: 20 }, () => limiter.run("account-1", maxConnections, counter.connect)),
      );
      expect(counter.highest).toBe(maxConnections);
    },
  );

  it("does not make one account wait for another account", async () => {
    const limiter = new ConnectionLimiter();
    const counter = connectionCounter();
    await Promise.all(["a", "b", "c"].map((id) => limiter.run(id, 1, counter.connect)));
    expect(counter.highest).toBe(3);
  });

  it("starts the waiting work in order, and gives back each result", async () => {
    const limiter = new ConnectionLimiter();
    const started: number[] = [];
    const work = [1, 2, 3].map((number) =>
      limiter.run("account-1", 1, async () => {
        started.push(number);
        await tick();
        return number * 10;
      }),
    );
    expect(await Promise.all(work)).toEqual([10, 20, 30]);
    expect(started).toEqual([1, 2, 3]);
  });

  it("frees the connection after an error", async () => {
    const limiter = new ConnectionLimiter();
    const fail = async () => Promise.reject(new Error("connection lost"));
    const failSync = () => {
      throw new Error("no client");
    };
    await expect(limiter.run("account-1", 1, fail)).rejects.toThrow("connection lost");
    await expect(limiter.run("account-1", 1, failSync)).rejects.toThrow("no client");
    await expect(limiter.run("account-1", 1, async () => "next")).resolves.toBe("next");
  });

  it("stops waiting when the caller cancels", async () => {
    const limiter = new ConnectionLimiter();
    const controller = new AbortController();
    let finish = (): void => undefined;
    const first = limiter.run("account-1", 1, () => new Promise<void>((done) => (finish = done)));
    const started: string[] = [];
    const second = limiter.run(
      "account-1",
      1,
      async () => started.push("second"),
      controller.signal,
    );
    const third = limiter.run("account-1", 1, async () => started.push("third"));
    controller.abort();
    await expect(second).rejects.toMatchObject({ name: "AbortError" });

    finish();
    await Promise.all([first, third]);
    expect(started).toEqual(["third"]);
  });

  it.each([0, -1, 1.5, Number.NaN])("refuses the limit %s", async (limit) => {
    await expect(new ConnectionLimiter().run("a", limit, async () => 1)).rejects.toThrow(
      RangeError,
    );
  });
});

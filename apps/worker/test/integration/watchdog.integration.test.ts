import process from "node:process";
import {
  COLLECTIONS,
  connectDatabase,
  decodeInt64,
  migrateDatabase,
  type DatabaseConnection,
  type MailAccountDoc,
} from "@inboxrove/db";
import type { Alert } from "@inboxrove/notify";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { runWatchdog } from "../../src/watchdog.js";

const mongoUri = process.env.MONGO_URI ?? "mongodb://127.0.0.1:27017/?replicaSet=rs0";
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const START = Date.parse("2026-12-01T00:00:00.000Z");

describe("Watchdog for stopped accounts", () => {
  let connection: DatabaseConnection;
  /** Each alert with its time in minutes after the start. */
  let alerts: [minute: number, type: Alert["type"], count: number][];
  let errors: unknown[];

  const accounts = () => connection.db.collection<MailAccountDoc>(COLLECTIONS.mailAccount);
  const update = (id: string, fields: Partial<MailAccountDoc>) =>
    accounts().updateOne({ id }, { $set: fields });
  const at = (ms: number) => new Date(START + ms);
  const add = (id: string, fields: Partial<MailAccountDoc> = {}) =>
    accounts().insertOne({
      id,
      owner_id: "owner",
      connector_kind: "imap",
      label: "Private label",
      lifecycle_state: "active",
      generation: 1,
      fence_revision: 0,
      sync_sequence: decodeInt64("1"),
      ack_sequence: decodeInt64("1"),
      created_at: at(-24 * HOUR),
      last_success_at: at(0),
      ...fields,
    });

  /** Runs the watchdog for some hours. `events` change the database at a time. */
  const run = async (
    hours: number,
    events: Readonly<Record<number, () => Promise<unknown>>> = {},
    send = async (): Promise<void> => undefined,
  ) => {
    let elapsed = 0;
    const stopping = new AbortController();
    const waiting = Object.entries(events).map(([ms, event]) => ({ ms: Number(ms), event }));
    await runWatchdog(
      {
        db: connection.db,
        stoppedAfterMs: 2 * HOUR,
        quietMs: 6 * HOUR,
        clock: {
          now: () => at(elapsed),
          sleep: async (ms) => {
            elapsed += ms;
            while (waiting[0] && waiting[0].ms <= elapsed) await waiting.shift()?.event();
            if (elapsed > hours * HOUR) stopping.abort();
          },
        },
        notifier: {
          send: async ({ type, accountCount }) => {
            await send();
            alerts.push([elapsed / MINUTE, type, accountCount]);
          },
        },
        onError: (error) => errors.push(error),
      },
      stopping.signal,
    );
  };

  beforeAll(async () => {
    connection = await connectDatabase(mongoUri, "inboxrove_watchdog_test");
    await connection.db.dropDatabase();
    await migrateDatabase(connection.db);
  });
  beforeEach(async () => {
    alerts = [];
    errors = [];
    await accounts().deleteMany({});
  });
  afterAll(async () => {
    await connection.db.dropDatabase();
    await connection.close();
  });

  it("sends one alert after the limit, and one when the account works again", async () => {
    await add("a");
    await run(10, { [9 * HOUR]: () => update("a", { last_success_at: at(9 * HOUR) }) });
    expect(alerts).toEqual([
      [121, "accounts_stopped", 1],
      [540, "accounts_recovered", 1],
    ]);
    expect(errors).toEqual([]);
  });

  it("puts accounts that stop together in one alert, also after a refused sign-in", async () => {
    await add("a");
    await add("b", { lifecycle_state: "reauthorization_required" });
    await add("c", { last_success_at: at(5 * HOUR) });
    await run(4);
    expect(alerts).toEqual([[121, "accounts_stopped", 2]]);
  });

  it("keeps quiet when an account stops again soon, and tells it after the quiet time", async () => {
    await add("a");
    await run(9, { [3 * HOUR]: () => update("a", { last_success_at: at(3 * HOUR) }) });
    expect(alerts).toEqual([
      [121, "accounts_stopped", 1],
      [180, "accounts_recovered", 1],
      // The account stopped again at minute 301, but the last alert was at minute 121.
      [121 + 360, "accounts_stopped", 1],
    ]);
  });

  it("says nothing about a paused account, and gives a new or resumed one the full time", async () => {
    await add("paused", { lifecycle_state: "paused", last_success_at: at(-9 * HOUR) });
    await add("resumed", { last_success_at: at(-9 * HOUR), resumed_at: at(0) });
    await add("new", { created_at: at(0), last_success_at: null });
    await run(1.9);
    expect(alerts).toEqual([]);
  });

  it("does not tell that an account works again after the owner paused it", async () => {
    await add("a");
    await run(5, { [3 * HOUR]: () => update("a", { lifecycle_state: "paused" }) });
    expect(alerts).toHaveLength(1);
  });

  it("waits after its start, so that the worker can check the accounts first", async () => {
    await add("a", { last_success_at: at(-9 * HOUR) });
    await run(1, { [5 * MINUTE]: () => update("a", { last_success_at: at(5 * MINUTE) }) });
    expect(alerts).toEqual([]);
  });

  it("tries again later when the alert server does not work", async () => {
    await add("a");
    let failures = 2;
    await run(4, {}, async () => {
      if (failures > 0) {
        failures -= 1;
        throw new Error("The alert server gave no answer");
      }
    });
    expect(errors).toHaveLength(2);
    expect(alerts).toEqual([[141, "accounts_stopped", 1]]);
  });
});

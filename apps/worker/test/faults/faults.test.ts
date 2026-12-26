import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { connectDatabase, migrateDatabase, type DatabaseConnection } from "@inboxrove/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Simulation } from "./simulation.js";

const mongoUri = process.env.MONGO_URI ?? "mongodb://127.0.0.1:27017/?replicaSet=rs0";
const oneSeed = process.env.FAULT_SEED;
const RUN_COUNT = Number(process.env.FAULT_RUNS ?? 200);
/** Each lane has its own database, so the runs do not disturb each other. */
const LANE_COUNT = 4;

describe("The sync with random faults", () => {
  const lanes: { connection: DatabaseConnection; ledgerPath: string }[] = [];
  let directory: string;

  beforeAll(async () => {
    directory = mkdtempSync(join(tmpdir(), "inboxrove-faults-"));
    for (let index = 0; index < LANE_COUNT; index += 1) {
      const connection = await connectDatabase(mongoUri, `inboxrove_fault_test_${index}`);
      await connection.db.dropDatabase();
      await migrateDatabase(connection.db);
      lanes.push({ connection, ledgerPath: join(directory, `ledger-${index}.json`) });
    }
  });
  afterAll(async () => {
    for (const { connection } of lanes) {
      await connection.db.dropDatabase();
      await connection.close();
    }
    rmSync(directory, { recursive: true, force: true });
  });

  const run = async (seed: number, laneIndex: number): Promise<readonly string[]> => {
    const lane = lanes[laneIndex];
    if (!lane) throw new Error("Unknown lane");
    const simulation = new Simulation(lane.connection, lane.ledgerPath, seed);
    try {
      await simulation.run();
    } catch (error) {
      throw new Error(
        [
          `Seed ${seed} failed: ${String(error)}`,
          `Run it again with: FAULT_SEED=${seed} pnpm test:faults`,
          "The last actions:",
          ...simulation.log.slice(-40),
        ].join("\n"),
        { cause: error },
      );
    }
    return simulation.log;
  };

  it("gives the same schedule for the same seed", async () => {
    const seed = Number(oneSeed ?? 1);
    const [first, second] = await Promise.all([run(seed, 0), run(seed, 1)]);
    expect(first).toEqual(second);
    expect(first.length).toBeGreaterThan(100);
  });

  it.skipIf(oneSeed !== undefined)(
    `keeps all rules in ${RUN_COUNT} runs`,
    async () => {
      const seeds = Array.from({ length: RUN_COUNT }, (_, index) => index + 1);
      const text: string[] = [];
      await Promise.all(
        lanes.map(async (_, laneIndex) => {
          for (let seed = seeds.shift(); seed !== undefined; seed = seeds.shift()) {
            text.push(...(await run(seed, laneIndex)));
          }
        }),
      );
      // The runs are useful only if each kind of fault occurred.
      for (const event of [
        "crash after_provider_response",
        "crash after_page_commit",
        "crash inside_publication",
        "crash after_publication",
        "all leases expire",
        "new epoch",
        "failure ConnectorError",
        "pause",
        "resume",
        "disconnect",
        "refresh",
        "(incremental)",
      ]) {
        expect(text.filter((line) => line.includes(event)).length, event).toBeGreaterThan(0);
      }
    },
    600_000,
  );
});

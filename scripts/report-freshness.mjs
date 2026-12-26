import process from "node:process";
import {
  FRESHNESS_LIMIT_MS,
  calculateFreshness,
  connectDatabase,
  findArrivals,
} from "../packages/db/dist/index.js";
import { readMongoUri } from "./mongo-tools.mjs";

// Shows how fast new mail appeared in InboxRove. See docs/runbook/freshness.md.

const HOUR_MS = 3_600_000;

const minutes = (ms) => `${(ms / 60_000).toFixed(1)} min`;

function line(name, { count, onTimeCount, onTimeShare, medianDelayMs, p95DelayMs, maxDelayMs }) {
  if (count === 0) return `${name}: no messages`;
  // Round down, so that a result below the target never looks like the target.
  const percent = (Math.floor(onTimeShare * 1_000) / 10).toFixed(1);
  return (
    `${name}: ${onTimeCount} of ${count} on time (${percent}%), ` +
    `median ${minutes(medianDelayMs)}, 95% in ${minutes(p95DelayMs)}, longest ${minutes(maxDelayMs)}`
  );
}

let connection;
try {
  const hours = Number(process.argv[2] ?? 24);
  if (!(hours > 0))
    throw new Error("Give a number of hours. For example: pnpm report:freshness 24");
  const to = new Date(Date.now() - FRESHNESS_LIMIT_MS);
  const from = new Date(to.getTime() - hours * HOUR_MS);
  connection = await connectDatabase(readMongoUri(), process.env.MONGO_DB_NAME ?? "inboxrove");
  const report = calculateFreshness(await findArrivals(connection.db, from, to));

  const lines = [
    `Messages that arrived from ${from.toISOString()} to ${to.toISOString()}`,
    `On time means: in InboxRove after at most ${minutes(FRESHNESS_LIMIT_MS)}`,
    "",
    line("Checks worked", report.healthy),
    ...[...report.healthyBySource].map(([source, group]) => line(`  ${source}`, group)),
    "",
    report.byProblem.size === 0
      ? "After failed checks: no messages"
      : "After failed checks (not in the result above):",
    ...[...report.byProblem].map(([problem, group]) => line(`  ${problem}`, group)),
  ];
  process.stdout.write(`${lines.join("\n")}\n`);
} catch (err) {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
} finally {
  await connection?.close();
}

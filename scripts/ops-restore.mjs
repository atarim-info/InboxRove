import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";
import { MongoClient } from "mongodb";
import { reconcileRestoredDatabase } from "../packages/db/dist/index.js";

const mongoUri = process.env.MONGO_URI ?? "mongodb://127.0.0.1:27017/?replicaSet=rs0";
const dbName = process.env.MONGO_DB_NAME ?? "inboxrove";
const inFile = resolve(process.cwd(), process.env.BACKUP_FILE ?? "backups/inboxrove.archive.gz");
const ledgerFile = resolve(
  process.cwd(),
  process.env.DELETION_LEDGER_FILE ?? "secrets/deletion-ledger.json",
);

const args = [
  `--uri=${mongoUri}`,
  `--nsInclude=${dbName}.*`,
  "--drop",
  "--gzip",
  `--archive=${inFile}`,
];
const direct = spawnSync("mongorestore", args, { stdio: "inherit" });

if (direct.error && direct.error.code === "ENOENT") {
  const archiveBytes = readFileSync(inFile);
  const composeArgs = [
    "compose",
    "-f",
    "infra/compose.dev.yaml",
    "exec",
    "-T",
    "mongo",
    "mongorestore",
    `--uri=mongodb://127.0.0.1:27017/?replicaSet=rs0`,
    `--nsInclude=${dbName}.*`,
    "--drop",
    "--gzip",
    "--archive",
  ];
  const viaDocker = spawnSync("docker", composeArgs, {
    input: archiveBytes,
    stdio: ["pipe", "inherit", "inherit"],
  });
  if (viaDocker.status !== 0) {
    process.exit(viaDocker.status ?? 1);
  }
} else if (direct.status !== 0) {
  process.exit(direct.status ?? 1);
}

const client = new MongoClient(mongoUri, { serverSelectionTimeoutMS: 5_000 });
try {
  await client.connect();
  const result = await reconcileRestoredDatabase(client.db(dbName), ledgerFile);
  process.stdout.write(
    `Restore complete for ${dbName}: mode=${result.mode}, purgedAccounts=${result.purgedAccounts}\n`,
  );
} finally {
  await client.close();
}

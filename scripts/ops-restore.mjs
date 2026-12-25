import { closeSync, openSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";
import { connectAndReconcile } from "../packages/db/dist/index.js";
import { readMongoUri, runMongoTool } from "./mongo-tools.mjs";

const mongoUri = readMongoUri();
const dbName = process.env.MONGO_DB_NAME ?? "inboxrove";
const inFile = resolve(process.cwd(), process.env.BACKUP_FILE ?? "backups/inboxrove.archive.gz");
const ledgerFile = resolve(
  process.cwd(),
  process.env.DELETION_LEDGER_FILE ?? "secrets/deletion-ledger.json",
);

// Stops here, before any change to the database, if the backup file does not exist.
const input = openSync(inFile, "r");
let restored;
const log = [];
try {
  restored = runMongoTool(
    "mongorestore",
    mongoUri,
    [`--nsInclude=${dbName}.*`, "--drop", "--gzip", "--archive"],
    { input, log },
  );
} finally {
  closeSync(input);
}

try {
  const result = await connectAndReconcile(mongoUri, dbName, ledgerFile, restored);
  if (result.mode === "reconciled") {
    process.stdout.write(
      `Restore complete for ${dbName}: mode=reconciled, purgedAccounts=${result.purgedAccounts}\n`,
    );
  } else {
    process.stderr.write(
      `Restore for ${dbName} needs the owner: mode=maintenance, reason=${result.reason}, pausedAccounts=${result.pausedAccounts}. See docs/runbook/backup-restore.md.\n`,
    );
    process.exitCode = 1;
  }
} catch (err) {
  process.stderr.write(
    `Could not finish the restore for ${dbName}: ${err instanceof Error ? err.message : String(err)}\nAccounts can still be active. Do not start the API or the worker. Run the restore again.\n`,
  );
  process.exitCode = 1;
}

// mongorestore exits 0 when the archive has nothing for this database name. Check this
// after the accounts are reconciled, because the summary text can differ by tool version.
if (restored && !/[1-9]\d* document\(s\) restored successfully/.test(log.join(""))) {
  process.stderr.write(
    `No documents were restored into ${dbName}. Check MONGO_DB_NAME and BACKUP_FILE.\n`,
  );
  process.exitCode = 1;
}

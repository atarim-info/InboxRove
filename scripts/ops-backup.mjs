import { closeSync, mkdirSync, openSync, renameSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import process from "node:process";
import { COLLECTIONS, prepareBackup } from "../packages/db/dist/index.js";
import { readMongoUri, runMongoTool } from "./mongo-tools.mjs";

const mongoUri = readMongoUri();
const dbName = process.env.MONGO_DB_NAME ?? "inboxrove";
const outFile = resolve(process.cwd(), process.env.BACKUP_FILE ?? "backups/inboxrove.archive.gz");
const partialFile = `${outFile}.partial`;
const ledgerFile = resolve(
  process.cwd(),
  process.env.DELETION_LEDGER_FILE ?? "secrets/deletion-ledger.json",
);

// Stops here, before the previous backup changes, if the database has no collections.
await prepareBackup(mongoUri, dbName, ledgerFile);

mkdirSync(dirname(outFile), { recursive: true });

// Replace the previous backup only after the new one is complete.
const output = openSync(partialFile, "w", 0o600);
let succeeded;
try {
  const options = [
    `--db=${dbName}`,
    // InboxRove keeps the text of an opened message for one hour only, so no backup has it.
    `--excludeCollection=${COLLECTIONS.messageText}`,
    "--gzip",
    "--archive",
  ];
  succeeded = runMongoTool("mongodump", mongoUri, options, { output });
} finally {
  closeSync(output);
}

if (succeeded) {
  renameSync(partialFile, outFile);
  process.stdout.write(`Backup written to ${outFile} (encryption key not included).\n`);
} else {
  rmSync(partialFile, { force: true });
  process.stderr.write("Backup failed. The previous backup file was not changed.\n");
  process.exitCode = 1;
}

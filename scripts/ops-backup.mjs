import { closeSync, mkdirSync, openSync, renameSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import process from "node:process";
import { runMongoTool } from "./mongo-tools.mjs";

const mongoUri = process.env.MONGO_URI ?? "mongodb://127.0.0.1:27017/?replicaSet=rs0";
const dbName = process.env.MONGO_DB_NAME ?? "inboxrove";
const outFile = resolve(process.cwd(), process.env.BACKUP_FILE ?? "backups/inboxrove.archive.gz");
const partialFile = `${outFile}.partial`;

mkdirSync(dirname(outFile), { recursive: true });

// Replace the previous backup only after the new one is complete.
const output = openSync(partialFile, "w", 0o600);
let succeeded;
try {
  succeeded = runMongoTool("mongodump", mongoUri, [`--db=${dbName}`, "--gzip", "--archive"], {
    output,
  });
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

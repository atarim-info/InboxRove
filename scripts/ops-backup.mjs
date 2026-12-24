import { spawnSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import process from "node:process";

const mongoUri = process.env.MONGO_URI ?? "mongodb://127.0.0.1:27017/?replicaSet=rs0";
const dbName = process.env.MONGO_DB_NAME ?? "inboxrove";
const outFile = resolve(process.cwd(), process.env.BACKUP_FILE ?? "backups/inboxrove.archive.gz");

mkdirSync(dirname(outFile), { recursive: true });

const args = [`--uri=${mongoUri}`, `--db=${dbName}`, "--gzip", `--archive=${outFile}`];
const direct = spawnSync("mongodump", args, { stdio: "inherit" });

if (direct.error && direct.error.code === "ENOENT") {
  const composeArgs = [
    "compose",
    "-f",
    "infra/compose.dev.yaml",
    "exec",
    "-T",
    "mongo",
    "mongodump",
    `--uri=mongodb://127.0.0.1:27017/?replicaSet=rs0`,
    `--db=${dbName}`,
    "--gzip",
    "--archive",
  ];
  const viaDocker = spawnSync("docker", composeArgs, { maxBuffer: 64 * 1024 * 1024 });
  if (viaDocker.status !== 0) {
    process.stderr.write(viaDocker.stderr?.toString("utf8") ?? "Docker mongodump failed\n");
    process.exit(viaDocker.status ?? 1);
  }
  const { writeFileSync } = await import("node:fs");
  writeFileSync(outFile, viaDocker.stdout);
} else if (direct.status !== 0) {
  process.exit(direct.status ?? 1);
}

process.stdout.write(`Backup written to ${outFile} (encryption key not included).\n`);

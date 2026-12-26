import { spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

// Prepares the folder and the database of a pilot installation, for the first start and after an
// upgrade. It never changes a secret that exists. See docs/runbook/pilot.md.

const SCRIPTS = dirname(fileURLToPath(import.meta.url));
const secretFiles = [process.env.SESSION_SECRET_FILE, process.env.ACK_TOKEN_SECRET_FILE];
const keyFile = process.env.VAULT_KEY_FILE;
const ledgerFile = process.env.DELETION_LEDGER_FILE;
const backupFile = process.env.BACKUP_FILE;

function run(script) {
  const { status } = spawnSync(process.execPath, [join(SCRIPTS, script)], { stdio: "inherit" });
  if (status !== 0) process.exit(status ?? 1);
}

if (![...secretFiles, keyFile, ledgerFile, backupFile].every(Boolean)) {
  process.stderr.write("Run this command with infra/compose.pilot.yaml. See the runbook.\n");
  process.exit(1);
}
for (const file of [keyFile, ledgerFile, backupFile, ...secretFiles]) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
}
for (const file of secretFiles) {
  if (existsSync(file)) continue;
  writeFileSync(file, `${randomBytes(32).toString("hex")}\n`, { mode: 0o600, flag: "wx" });
  process.stdout.write(`Secret created: ${file}\n`);
}
run("db-migrate.mjs");
// With an existing key file, this command would change the key.
if (!existsSync(keyFile)) run("vault-rotate.mjs");
process.stdout.write("The installation is ready to start.\n");

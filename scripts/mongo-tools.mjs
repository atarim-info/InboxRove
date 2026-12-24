import process from "node:process";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const LOCAL_URI = /^mongodb:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/|$)/;

/**
 * Runs mongodump or mongorestore and streams the archive through file descriptors.
 * Uses the dev container only if the tool is not installed and mongoUri is a local
 * database without a login. Any other URI could be a different database.
 * Returns true if the tool succeeded.
 */
export function runMongoTool(tool, mongoUri, args, { input = "ignore", output = "inherit" }) {
  const stdio = [input, output, "inherit"];
  const configDir = mkdtempSync(join(tmpdir(), "inboxrove-mongo-tool-"));
  try {
    // A config file keeps the database password out of the process list.
    const configFile = join(configDir, "config.yaml");
    writeFileSync(configFile, `uri: ${JSON.stringify(mongoUri)}\n`, { mode: 0o600 });
    const direct = spawnSync(tool, [`--config=${configFile}`, ...args], { stdio });
    if (direct.error?.code !== "ENOENT") {
      return direct.status === 0;
    }
  } finally {
    rmSync(configDir, { recursive: true, force: true });
  }

  if (!LOCAL_URI.test(mongoUri)) {
    process.stderr.write(
      `${tool} is not installed. Install the MongoDB Database Tools to use a database that is not the local dev database.\n`,
    );
    return false;
  }

  const composeArgs = ["compose", "-f", "infra/compose.dev.yaml", "exec", "-T", "mongo", tool];
  const uriArg = "--uri=mongodb://127.0.0.1:27017/?replicaSet=rs0";
  return spawnSync("docker", [...composeArgs, uriArg, ...args], { stdio }).status === 0;
}

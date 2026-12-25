import process from "node:process";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const LOCAL_URI = /^mongodb:\/\/(?:127\.0\.0\.1|localhost|\[::1\])(?::(\d+))?(?:\/|$)/;

/** The same rule as the API and worker: MONGO_URI wins, then MONGO_URI_FILE. */
export function readMongoUri() {
  const direct = process.env.MONGO_URI;
  const file = process.env.MONGO_URI_FILE?.trim();
  if (direct || !file) {
    return direct || "mongodb://127.0.0.1:27017/?replicaSet=rs0";
  }
  const value = readFileSync(file, "utf8").trim();
  if (!value) {
    throw new Error(`MONGO_URI_FILE is empty: ${file}`);
  }
  return value;
}

// True only for the port that infra/compose.dev.yaml publishes.
function isDevContainer(mongoUri) {
  const match = LOCAL_URI.exec(mongoUri);
  return match !== null && (match[1] ?? "27017") === (process.env.MONGO_PORT || "27017");
}

/**
 * Runs mongodump or mongorestore and streams the archive through file descriptors.
 * Uses the dev container only if the tool is not installed and mongoUri is the local
 * dev database (published port, no login). Any other URI could be a different database.
 * Returns true if the tool succeeded. With a log array, it also collects stderr there.
 */
export function runMongoTool(tool, mongoUri, args, { input = "ignore", output = "inherit", log }) {
  const stdio = [input, output, log ? "pipe" : "inherit"];
  const run = (command, commandArgs) => {
    const res = spawnSync(command, commandArgs, { stdio, maxBuffer: 64 * 1024 * 1024 });
    if (log && res.stderr) {
      process.stderr.write(res.stderr);
      log.push(res.stderr.toString("utf8"));
    }
    return res;
  };
  const configDir = mkdtempSync(join(tmpdir(), "inboxrove-mongo-tool-"));
  try {
    // A config file keeps the database password out of the process list.
    const configFile = join(configDir, "config.yaml");
    writeFileSync(configFile, `uri: ${JSON.stringify(mongoUri)}\n`, { mode: 0o600 });
    const direct = run(tool, [`--config=${configFile}`, ...args]);
    if (direct.error?.code !== "ENOENT") {
      return direct.status === 0;
    }
  } finally {
    rmSync(configDir, { recursive: true, force: true });
  }

  if (!isDevContainer(mongoUri)) {
    process.stderr.write(
      `${tool} is not installed. Install the MongoDB Database Tools to use a database that is not the local dev database.\n`,
    );
    return false;
  }

  const composeArgs = ["compose", "-f", "infra/compose.dev.yaml", "exec", "-T", "mongo", tool];
  const uriArg = "--uri=mongodb://127.0.0.1:27017/?replicaSet=rs0";
  return run("docker", [...composeArgs, uriArg, ...args]).status === 0;
}

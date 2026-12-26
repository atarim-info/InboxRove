import { readFileSync } from "node:fs";
import process from "node:process";
import { hashPassword } from "../apps/api/dist/index.js";
import {
  CURRENT_SCHEMA_VERSION,
  connectDatabase,
  provisionLocalOwner,
  readSchemaVersion,
} from "../packages/db/dist/index.js";
import { askHidden } from "./ask-hidden.mjs";
import { readMongoUri } from "./mongo-tools.mjs";

async function readPassword() {
  if (!process.stdin.isTTY) {
    return readFileSync(0, "utf8").replace(/\r?\n$/, "");
  }
  const password = await askHidden("New owner password (at least 12 characters): ");
  if ((await askHidden("Type it again: ")) !== password) {
    throw new Error("The two passwords are different.");
  }
  return password;
}

let connection;
try {
  const passwordHash = await hashPassword(await readPassword());
  connection = await connectDatabase(readMongoUri(), process.env.MONGO_DB_NAME ?? "inboxrove");
  if ((await readSchemaVersion(connection.db)) !== CURRENT_SCHEMA_VERSION) {
    throw new Error(
      "The database does not have the current schema version. Run pnpm db:migrate first.",
    );
  }
  const { created } = await provisionLocalOwner(connection, passwordHash);
  process.stdout.write(
    created ? "Owner created.\n" : "Owner password changed. All sessions are signed out.\n",
  );
} catch (err) {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
} finally {
  await connection?.close();
}

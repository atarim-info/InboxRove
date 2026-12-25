import {
  closeSync,
  copyFileSync,
  constants,
  existsSync,
  mkdirSync,
  openSync,
  rmSync,
} from "node:fs";
import { dirname, resolve } from "node:path";
import process from "node:process";
import {
  CURRENT_SCHEMA_VERSION,
  connectDatabase,
  listAllCredentials,
  readSchemaVersion,
  replaceCredential,
} from "../packages/db/dist/index.js";
import {
  addKey,
  currentVersion,
  decryptSecret,
  encryptSecret,
  readKeyring,
  writeKeyring,
} from "../packages/vault/dist/index.js";
import { readMongoUri } from "./mongo-tools.mjs";

const keyFile = resolve(process.cwd(), process.env.VAULT_KEY_FILE ?? "secrets/vault.key");
const lockFile = `${keyFile}.lock`;

async function rotate(db) {
  if ((await readSchemaVersion(db)) !== CURRENT_SCHEMA_VERSION) {
    throw new Error(
      "The database does not have the current schema version. Run pnpm db:migrate first.",
    );
  }
  const stored = await listAllCredentials(db);

  if (!existsSync(keyFile)) {
    if (stored.length > 0) {
      throw new Error(
        `The key file is missing, but the database has ${stored.length} credential(s): ${keyFile}. Restore the key file.`,
      );
    }
    writeKeyring(keyFile, addKey(new Map()));
    return `Key file created: ${keyFile}. Keep a copy outside the database backup.`;
  }

  // Read every credential first. A missing or wrong key stops the command before any change.
  const oldKeys = readKeyring(keyFile);
  const secrets = stored.map((credential) => {
    try {
      return { credential, secret: decryptSecret(oldKeys, credential, credential) };
    } catch (err) {
      throw new Error(`Account ${credential.accountId}: ${err.message}`, { cause: err });
    }
  });

  // More than one key means that an earlier rotation stopped. Finish that rotation.
  const keys = oldKeys.size > 1 ? oldKeys : addKey(oldKeys);
  const version = currentVersion(keys);
  if (keys !== oldKeys) {
    const previousFile = `${keyFile}.before-v${version}`;
    copyFileSync(keyFile, previousFile, constants.COPYFILE_EXCL);
    // The new key must be on the disk before the first credential needs it.
    writeKeyring(keyFile, keys);
  }

  for (const { credential, secret } of secrets) {
    if (credential.keyVersion !== version) {
      await replaceCredential(db, credential, encryptSecret(keys, secret, credential));
    }
  }

  // Remove the old keys only after the new key alone can read every credential.
  const newKeyOnly = new Map([[version, keys.get(version)]]);
  const rotated = await listAllCredentials(db);
  for (const credential of rotated) {
    try {
      decryptSecret(newKeyOnly, credential, credential);
    } catch {
      throw new Error(
        `Account ${credential.accountId} does not use the new key yet. The old key is still in the key file. Stop the API and the worker, then run the command again.`,
      );
    }
  }
  writeKeyring(keyFile, newKeyOnly);
  return `Key version ${version} is active. ${rotated.length} credential(s) use it. Files with the name ${keyFile}.before-v* hold older keys. See docs/runbook/keys.md.`;
}

let connection;
let locked = false;
try {
  mkdirSync(dirname(keyFile), { recursive: true });
  try {
    closeSync(openSync(lockFile, "wx"));
    locked = true;
  } catch (err) {
    if (err.code === "EEXIST") {
      throw new Error(
        `Another key rotation is running. If it is not, delete ${lockFile} and run the command again.`,
        { cause: err },
      );
    }
    throw err;
  }
  connection = await connectDatabase(readMongoUri(), process.env.MONGO_DB_NAME ?? "inboxrove");
  process.stdout.write(`${await rotate(connection.db)}\n`);
} catch (err) {
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
} finally {
  await connection?.close();
  if (locked) {
    rmSync(lockFile, { force: true });
  }
}

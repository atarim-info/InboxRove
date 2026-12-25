import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { gunzipSync } from "node:zlib";
import {
  COLLECTIONS,
  connectDatabase,
  findAccount,
  findCredential,
  migrateDatabase,
  saveCredential,
  type DatabaseConnection,
} from "@inboxrove/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  addKey,
  decryptSecret,
  encryptSecret,
  readKeyring,
  writeKeyring,
  type Keyring,
} from "../../src/index.js";

const mongoUri = process.env.MONGO_URI ?? "mongodb://127.0.0.1:27017/?replicaSet=rs0";
const testDbName = "inboxrove_vault_integration_test";
const OWNER = "owner-1";
const SECRETS = { "account-1": "fixture-plaintext-one", "account-2": "fixture-plaintext-two" };

describe("Credential vault with the database", () => {
  let connection: DatabaseConnection;
  let tempDir: string;
  let keyFile: string;
  let keyring: Keyring;

  const run = (script: string, env: Record<string, string> = {}) => {
    const res = spawnSync("pnpm", ["--silent", script], {
      env: {
        ...process.env,
        MONGO_URI: mongoUri,
        MONGO_DB_NAME: testDbName,
        VAULT_KEY_FILE: keyFile,
        ...env,
      },
      encoding: "utf8",
      shell: process.platform === "win32",
    });
    return { status: res.status, output: `${res.stdout}${res.stderr}` };
  };
  const save = (accountId: string, secret: string, keys = keyring, ownerId = OWNER) =>
    saveCredential(
      connection,
      ownerId,
      accountId,
      encryptSecret(keys, secret, { ownerId, accountId }),
    );
  const read = async (accountId: string, keys: Keyring) => {
    const stored = await findCredential(connection.db, OWNER, accountId);
    return stored && decryptSecret(keys, stored, { ownerId: OWNER, accountId });
  };
  const credentials = () => connection.db.collection(COLLECTIONS.mailCredential);

  beforeAll(async () => {
    connection = await connectDatabase(mongoUri, testDbName);
    tempDir = mkdtempSync(join(tmpdir(), "inboxrove-vault-test-"));
  });

  beforeEach(async () => {
    const { db } = connection;
    await db.dropDatabase();
    await migrateDatabase(db);
    keyFile = join(mkdtempSync(join(tempDir, "case-")), "vault.key");
    keyring = addKey(new Map());
    writeKeyring(keyFile, keyring);
    await db.collection(COLLECTIONS.mailAccount).insertMany(
      Object.keys(SECRETS).map((id) => ({
        id,
        owner_id: OWNER,
        connector_kind: "imap",
        label: `Label of ${id}`,
        lifecycle_state: "active",
        generation: 1,
        fence_revision: 0,
        sync_sequence: 0n,
        ack_sequence: 0n,
      })),
    );
    for (const [accountId, secret] of Object.entries(SECRETS)) {
      expect(await save(accountId, secret)).toBe(true);
    }
  });

  afterAll(async () => {
    await connection.db.dropDatabase();
    await connection.close();
    rmSync(tempDir, { recursive: true, force: true });
  });

  it("stores one credential per account, only for its owner", async () => {
    expect(await read("account-1", keyring)).toBe(SECRETS["account-1"]);
    expect(await save("account-1", "fixture-replacement")).toBe(true);
    expect(await read("account-1", keyring)).toBe("fixture-replacement");
    expect(await credentials().countDocuments()).toBe(2);

    expect(await save("account-1", "x", keyring, "owner-2")).toBe(false);
    expect(await save("missing", "x")).toBe(false);
    expect(await findCredential(connection.db, "owner-2", "account-1")).toBeNull();
    await connection.db
      .collection(COLLECTIONS.mailAccount)
      .updateOne({ id: "account-2" }, { $set: { lifecycle_state: "deleting" } });
    expect(await save("account-2", "x")).toBe(false);
    expect(await credentials().countDocuments()).toBe(2);
  });

  it("has no plaintext in an account, in the database or in a backup", async () => {
    const account = JSON.stringify(await findAccount(connection.db, OWNER, "account-1"));
    expect(account).toContain("Label of account-1");
    expect(account).not.toMatch(/ciphertext|nonce|fixture-plaintext/);

    const backupDir = mkdtempSync(join(tempDir, "backup-"));
    const backupFile = join(backupDir, "backup.archive.gz");
    const backup = run("ops:backup", {
      BACKUP_FILE: backupFile,
      DELETION_LEDGER_FILE: join(backupDir, "ledger.json"),
    });
    expect(backup.status, backup.output).toBe(0);
    const content = gunzipSync(readFileSync(backupFile));
    // These two values show that the backup holds the account and its credential.
    expect(content.includes("Label of account-1")).toBe(true);
    const stored = await findCredential(connection.db, OWNER, "account-1");
    expect(content.includes(stored?.ciphertext as string)).toBe(true);
    const key = keyring.get(1) as Buffer;
    for (const secret of [...Object.values(SECRETS), key.toString("base64")]) {
      expect(content.includes(secret)).toBe(false);
      expect(content.includes(Buffer.from(secret).toString("base64"))).toBe(false);
    }
    expect(content.includes(key)).toBe(false);
  }, 60_000);

  it("changes the key, so that the old key is no longer needed", async () => {
    const res = run("vault:rotate");
    expect(res.status, res.output).toBe(0);
    const rotated = readKeyring(keyFile);
    expect([...rotated.keys()]).toEqual([2]);
    expect(await credentials().distinct("key_version")).toEqual([2]);
    for (const [accountId, secret] of Object.entries(SECRETS)) {
      expect(await read(accountId, rotated)).toBe(secret);
      await expect(read(accountId, keyring)).rejects.toThrow("no key with version 2");
      expect(res.output).not.toContain(secret);
    }
    for (const key of [...keyring.values(), ...rotated.values()]) {
      expect(res.output).not.toContain(key.toString("base64"));
    }
    // The old key stays in a separate file, because older backups need it.
    expect(readKeyring(`${keyFile}.before-v2`)).toEqual(keyring);
    // Only these two files remain. The lock file and the partial file are gone.
    expect(readdirSync(join(keyFile, ".."))).toHaveLength(2);
  }, 60_000);

  it("finishes a rotation that stopped in the middle", async () => {
    const both = addKey(keyring);
    writeKeyring(keyFile, both);
    await save("account-1", SECRETS["account-1"], both);

    const res = run("vault:rotate");
    expect(res.status, res.output).toBe(0);
    expect([...readKeyring(keyFile)]).toEqual([[2, both.get(2)]]);
    expect(await read("account-1", readKeyring(keyFile))).toBe(SECRETS["account-1"]);
    expect(await read("account-2", readKeyring(keyFile))).toBe(SECRETS["account-2"]);
  }, 60_000);

  it("changes nothing when it cannot decrypt a credential", async () => {
    await credentials().updateOne({ account_id: "account-2" }, { $set: { ciphertext: "AAAA" } });
    const before = [readFileSync(keyFile, "utf8"), await credentials().find().toArray()];

    const res = run("vault:rotate");
    expect(res.status, res.output).toBe(1);
    expect(res.output).toContain("Account account-2");
    expect([readFileSync(keyFile, "utf8"), await credentials().find().toArray()]).toEqual(before);
    expect(readdirSync(join(keyFile, ".."))).toEqual(["vault.key"]);
  }, 60_000);

  it("does not run twice at the same time", () => {
    writeFileSync(`${keyFile}.lock`, "");
    const res = run("vault:rotate");
    expect(res.status, res.output).toBe(1);
    expect(res.output).toContain("Another key rotation is running");
    expect(readKeyring(keyFile)).toEqual(keyring);
    expect(existsSync(`${keyFile}.lock`)).toBe(true);
  }, 60_000);

  it("creates the first key only if the database has no credential", async () => {
    rmSync(keyFile);
    const refused = run("vault:rotate");
    expect(refused.status, refused.output).toBe(1);
    expect(refused.output).toContain("Restore the key file");
    expect(existsSync(keyFile)).toBe(false);

    await credentials().deleteMany({});
    const created = run("vault:rotate");
    expect(created.status, created.output).toBe(0);
    expect([...readKeyring(keyFile).keys()]).toEqual([1]);
  }, 60_000);
});

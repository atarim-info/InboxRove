import { mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  addKey,
  currentVersion,
  decryptSecret,
  encryptSecret,
  readKeyring,
  VaultError,
  writeKeyring,
} from "../src/index.js";

const SECRET = "fixture app pässword";
const CONTEXT = { ownerId: "owner-1", accountId: "account-1" };
const keyring = addKey(new Map());

describe("Credential encryption", () => {
  it("decrypts what it encrypted and hides the plaintext", () => {
    const encrypted = encryptSecret(keyring, SECRET, CONTEXT);
    expect(decryptSecret(keyring, encrypted, CONTEXT)).toBe(SECRET);
    expect(encrypted.keyVersion).toBe(1);
    expect(Buffer.from(encrypted.ciphertext, "base64").includes(SECRET)).toBe(false);
  });

  it("uses a new nonce each time", () => {
    const results = Array.from({ length: 50 }, () => encryptSecret(keyring, SECRET, CONTEXT));
    expect(new Set(results.map((r) => r.nonce)).size).toBe(50);
    expect(new Set(results.map((r) => r.ciphertext)).size).toBe(50);
  });

  it("fails when any byte of the ciphertext or the nonce changed", () => {
    const encrypted = encryptSecret(keyring, SECRET, CONTEXT);
    for (const field of ["ciphertext", "nonce"] as const) {
      const original = Buffer.from(encrypted[field], "base64");
      for (let i = 0; i < original.length; i += 1) {
        const changed = Buffer.from(original);
        changed[i] = (changed[i] as number) ^ 1;
        const modified = { ...encrypted, [field]: changed.toString("base64") };
        expect(() => decryptSecret(keyring, modified, CONTEXT), `${field} ${i}`).toThrow(
          VaultError,
        );
      }
    }
    for (const ciphertext of ["", encrypted.ciphertext.slice(0, 12)]) {
      expect(() => decryptSecret(keyring, { ...encrypted, ciphertext }, CONTEXT)).toThrow(
        VaultError,
      );
    }
  });

  it("fails closed for a wrong key, a missing key and another account", () => {
    const encrypted = encryptSecret(keyring, SECRET, CONTEXT);
    const wrongKey = addKey(new Map());
    expect(() => decryptSecret(wrongKey, encrypted, CONTEXT)).toThrow(VaultError);
    expect(() => decryptSecret(new Map(), encrypted, CONTEXT)).toThrow("no key with version 1");
    for (const other of [{ ownerId: "owner-2" }, { accountId: "account-2" }]) {
      expect(() => decryptSecret(keyring, encrypted, { ...CONTEXT, ...other })).toThrow(VaultError);
    }
  });

  it("encrypts with the newest key and still decrypts with an older key", () => {
    const old = encryptSecret(keyring, SECRET, CONTEXT);
    const both = addKey(keyring);
    expect(encryptSecret(both, SECRET, CONTEXT).keyVersion).toBe(2);
    expect(decryptSecret(both, old, CONTEXT)).toBe(SECRET);
  });
});

describe("Key file", () => {
  let dir: string;
  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), "inboxrove-vault-"));
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("reads the keys that it wrote and limits the file permissions", () => {
    const file = join(dir, "new", "vault.key");
    const keys = addKey(keyring);
    writeKeyring(file, keys);
    expect(readKeyring(file)).toEqual(keys);
    expect(currentVersion(readKeyring(file))).toBe(2);
    expect(readdirSync(join(dir, "new"))).toEqual(["vault.key"]);
    if (process.platform !== "win32") {
      expect(statSync(file).mode & 0o777).toBe(0o600);
    }
  });

  it("rejects a damaged key file and does not show its content", () => {
    const file = join(dir, "bad.key");
    const key = Buffer.alloc(32, 7).toString("base64");
    const short = Buffer.alloc(16, 7).toString("base64");
    const bad = ["", "k".repeat(64), key, `0:${key}`, `1:${short}`, `1:${key}\n1:${key}`];
    for (const content of bad) {
      writeFileSync(file, content);
      let message = "";
      try {
        readKeyring(file);
      } catch (err) {
        message = (err as Error).message;
      }
      expect(message, content).toContain("docs/runbook/keys.md");
      expect(message).not.toContain(key);
      expect(message).not.toContain("kkkk");
    }
  });
});

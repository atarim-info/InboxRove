import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

const KEY_BYTES = 32;
const KEY_LINE = /^([1-9]\d{0,8}):([A-Za-z0-9+/]{43}=)$/;

/** All known keys by version. The highest version encrypts. Older versions only decrypt. */
export type Keyring = ReadonlyMap<number, Buffer>;

export function currentVersion(keyring: Keyring): number {
  if (keyring.size === 0) {
    throw new Error("The vault has no key.");
  }
  return Math.max(...keyring.keys());
}

/** Returns the same keys and one new random key with the next version. */
export function addKey(keyring: Keyring): Keyring {
  const next = keyring.size === 0 ? 1 : currentVersion(keyring) + 1;
  return new Map([...keyring, [next, randomBytes(KEY_BYTES)]]);
}

/** Reads a key file. Each line is "version:key", and the key is 32 bytes in base64. */
export function readKeyring(path: string): Keyring {
  const lines = readFileSync(path, "utf8")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
  const keyring = new Map<number, Buffer>();
  for (const line of lines) {
    const [, version, key] = KEY_LINE.exec(line) ?? [];
    if (!version || !key || keyring.has(Number(version))) {
      // Do not show the line, because it can contain a key.
      throw new Error(`The vault key file is not valid: ${path}. See docs/runbook/keys.md.`);
    }
    keyring.set(Number(version), Buffer.from(key, "base64"));
  }
  if (keyring.size === 0) {
    throw new Error(`The vault key file is empty: ${path}. See docs/runbook/keys.md.`);
  }
  return keyring;
}

/** Writes a new file, then renames it. A crash cannot leave a half-written key file. */
export function writeKeyring(path: string, keyring: Keyring): void {
  mkdirSync(dirname(path), { recursive: true });
  const lines = [...keyring].map(([version, key]) => `${version}:${key.toString("base64")}\n`);
  const partialPath = `${path}.partial`;
  writeFileSync(partialPath, lines.join(""), { encoding: "utf8", mode: 0o600, flush: true });
  renameSync(partialPath, path);
}

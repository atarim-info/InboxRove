import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import { currentVersion, type Keyring } from "./keyring.js";

const ALGORITHM = "aes-256-gcm";
const NONCE_BYTES = 12;
const TAG_BYTES = 16;

export interface EncryptedSecret {
  readonly keyVersion: number;
  /** Base64. */
  readonly nonce: string;
  /** Base64. The last 16 bytes are the authentication tag, which shows a change. */
  readonly ciphertext: string;
}

/** The account that a secret belongs to. A secret does not decrypt for another account. */
export interface SecretContext {
  readonly ownerId: string;
  readonly accountId: string;
}

export class VaultError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "VaultError";
  }
}

const contextBytes = ({ ownerId, accountId }: SecretContext, keyVersion: number) =>
  Buffer.from(JSON.stringify(["inboxrove-credential", keyVersion, ownerId, accountId]));

export function encryptSecret(
  keyring: Keyring,
  secret: string,
  context: SecretContext,
): EncryptedSecret {
  const keyVersion = currentVersion(keyring);
  const nonce = randomBytes(NONCE_BYTES);
  const cipher = createCipheriv(ALGORITHM, keyring.get(keyVersion) as Buffer, nonce);
  cipher.setAAD(contextBytes(context, keyVersion));
  const ciphertext = Buffer.concat([
    cipher.update(secret, "utf8"),
    cipher.final(),
    cipher.getAuthTag(),
  ]);
  return {
    keyVersion,
    nonce: nonce.toString("base64"),
    ciphertext: ciphertext.toString("base64"),
  };
}

/** Throws a VaultError if the key is missing or wrong, or if the stored data changed. */
export function decryptSecret(
  keyring: Keyring,
  encrypted: EncryptedSecret,
  context: SecretContext,
): string {
  const key = keyring.get(encrypted.keyVersion);
  if (!key) {
    throw new VaultError(`The vault has no key with version ${encrypted.keyVersion}.`);
  }
  try {
    const data = Buffer.from(encrypted.ciphertext, "base64");
    const nonce = Buffer.from(encrypted.nonce, "base64");
    const decipher = createDecipheriv(ALGORITHM, key, nonce, { authTagLength: TAG_BYTES });
    decipher.setAAD(contextBytes(context, encrypted.keyVersion));
    decipher.setAuthTag(data.subarray(-TAG_BYTES));
    const secret = [decipher.update(data.subarray(0, -TAG_BYTES)), decipher.final()];
    return Buffer.concat(secret).toString("utf8");
  } catch {
    throw new VaultError(
      "The credential cannot be decrypted. The key is wrong or the data changed.",
    );
  }
}

export const WORKSPACE_PACKAGE = "@inboxrove/vault";
export {
  decryptSecret,
  encryptSecret,
  VaultError,
  type EncryptedSecret,
  type SecretContext,
} from "./cipher.js";
export { addKey, currentVersion, readKeyring, writeKeyring, type Keyring } from "./keyring.js";

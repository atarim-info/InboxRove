import type { Phone } from "./phone";

/**
 * For the browser tests only. InboxRove does not publish a web version of this app. The key is
 * only in the memory of the page, and a test gives the text of the QR code.
 */
const ALGORITHM = { name: "ECDSA", namedCurve: "P-256", hash: "SHA-256" };
const CONNECTION = "inboxrove.connection";
let keys: CryptoKeyPair | undefined;

const encode = (data: ArrayBuffer | Uint8Array): string =>
  btoa(String.fromCharCode(...new Uint8Array(data)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");

/** Browsers give the two numbers of a signature. Android and the API use the DER form. */
function toDer(signature: Uint8Array): Uint8Array {
  const number = (bytes: Uint8Array): number[] => {
    const start = bytes.findIndex((byte) => byte !== 0);
    const digits = [...bytes.subarray(start)];
    if ((digits[0] ?? 0) >= 0x80) digits.unshift(0);
    return [2, digits.length, ...digits];
  };
  const body = [...number(signature.subarray(0, 32)), ...number(signature.subarray(32))];
  return Uint8Array.from([0x30, body.length, ...body]);
}

export const phone: Phone = {
  async createKey() {
    keys = await crypto.subtle.generateKey(ALGORITHM, false, ["sign", "verify"]);
    return encode(await crypto.subtle.exportKey("spki", keys.publicKey));
  },
  async deleteKey() {
    keys = undefined;
  },
  async sign(text) {
    if (!keys) throw new Error("The phone has no key");
    const data = new TextEncoder().encode(text);
    return encode(
      toDer(new Uint8Array(await crypto.subtle.sign(ALGORITHM, keys.privateKey, data))),
    );
  },
  sha256: async (text) =>
    encode(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))),
  randomText: async () => encode(crypto.getRandomValues(new Uint8Array(18))),
  readConnection: async () => sessionStorage.getItem(CONNECTION),
  async saveConnection(value) {
    if (value === null) sessionStorage.removeItem(CONNECTION);
    else sessionStorage.setItem(CONNECTION, value);
  },
  scan: async () => (globalThis as { qrCodeForTest?: string }).qrCodeForTest ?? null,
};

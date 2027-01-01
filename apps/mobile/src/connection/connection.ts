import type { Device } from "@inboxrove/api-types";
import { readAnswer } from "@inboxrove/client";
import type { Phone } from "../phone";

/** Where this phone is connected. It is not a secret: without the key it gives no access. */
export interface Connection {
  /** The address of the BFF, for example `https://phone.example.test`. */
  readonly url: string;
  readonly deviceId: string;
}

export interface PairingCode {
  readonly url: string;
  readonly code: string;
}

/** The app talks only to a server with HTTPS, and never to a path that somebody else chose. */
function isServerAddress(value: unknown): value is string {
  return typeof value === "string" && /^https:\/\/[a-z0-9.-]+(:\d{1,5})?$/i.test(value);
}

function parseJson(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    return typeof value === "object" ? (value as Record<string, unknown> | null) : null;
  } catch {
    return null;
  }
}

/** Reads the text of the QR code on the page "Phones". Returns null for each other code. */
export function readPairingCode(text: string): PairingCode | null {
  const value = parseJson(text);
  if (value?.v !== 1 || !isServerAddress(value.url) || typeof value.code !== "string") return null;
  return { url: value.url, code: value.code };
}

export async function readConnection(phone: Phone): Promise<Connection | null> {
  const value = parseJson((await phone.readConnection()) ?? "");
  if (!isServerAddress(value?.url) || typeof value.deviceId !== "string") return null;
  return { url: value.url, deviceId: value.deviceId };
}

/** Makes a new key, and gives the public part to the server together with the one-time code. */
export async function connect(
  phone: Phone,
  { url, code }: PairingCode,
  name: string,
  fetchFunction: typeof fetch = fetch,
): Promise<Connection> {
  const publicKey = await phone.createKey();
  const response = await fetchFunction(`${url}/api/auth/devices`, {
    method: "POST",
    headers: { accept: "application/json", "content-type": "application/json" },
    body: JSON.stringify({ code, name, publicKey }),
  });
  const device = (await readAnswer(response)) as Device;
  const connection = { url, deviceId: device.id };
  await phone.saveConnection(JSON.stringify(connection));
  return connection;
}

export async function forgetConnection(phone: Phone): Promise<void> {
  await phone.saveConnection(null);
  await phone.deleteKey();
}

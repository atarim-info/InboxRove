import { createHash, createPublicKey, verify, type KeyObject } from "node:crypto";
import { Readable } from "node:stream";
import { DEVICE_HEADERS, deviceSigningText } from "@inboxrove/core";
import { findDevice, takeNonce, touchDevice, type Db, type OwnerDeviceDoc } from "@inboxrove/db";
import type { FastifyRequest } from "fastify";
import { ApiError } from "../errors.js";

/** The clock of a phone can be a little wrong. */
const MAX_CLOCK_DIFFERENCE_MS = 2 * 60 * 1000;
const MAX_BODY_BYTES = 16 * 1024;
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const NONCE = /^[\w-]{22,64}$/;
const SHA256 = /^[\w-]{43}$/;
const SIGNATURE = /^[\w-]{80,110}$/;

/** Returns null for each key that is not an ECDSA key with the curve P-256. */
export function readPublicKey(text: string): KeyObject | null {
  try {
    const key = createPublicKey({
      key: Buffer.from(text, "base64url"),
      format: "der",
      type: "spki",
    });
    const isP256 =
      key.asymmetricKeyType === "ec" && key.asymmetricKeyDetails?.namedCurve === "prime256v1";
    return isP256 ? key : null;
  } catch {
    return null;
  }
}

export const isDeviceRequest = ({ headers }: FastifyRequest): boolean =>
  headers[DEVICE_HEADERS.id] !== undefined;

const header = ({ headers }: FastifyRequest, name: string, form: RegExp): string | null => {
  const value = headers[name];
  return typeof value === "string" && form.test(value) ? value : null;
};

/**
 * Finds the phone that signed this request. Returns null if the phone is not known, the signature
 * is wrong, or the request is old. It does not check the body: see `checkedBody`.
 */
export async function authenticateDevice(
  db: Db,
  request: FastifyRequest,
  now: Date,
): Promise<OwnerDeviceDoc | null> {
  const deviceId = header(request, DEVICE_HEADERS.id, UUID);
  const time = header(request, DEVICE_HEADERS.time, /^\d{13}$/);
  const nonce = header(request, DEVICE_HEADERS.nonce, NONCE);
  const bodyHash = header(request, DEVICE_HEADERS.bodyHash, SHA256);
  const signature = header(request, DEVICE_HEADERS.signature, SIGNATURE);
  if (!deviceId || !time || !nonce || !bodyHash || !signature) return null;
  if (Math.abs(now.getTime() - Number(time)) > MAX_CLOCK_DIFFERENCE_MS) return null;

  const device = await findDevice(db, deviceId, now);
  const key = device && readPublicKey(device.public_key);
  if (!key) return null;
  const { method, url } = request;
  const text = deviceSigningText({ method, url, deviceId, time, nonce, bodyHash });
  if (!verify("sha256", Buffer.from(text), key, Buffer.from(signature, "base64url"))) return null;

  // Only after the signature check, so that a stranger cannot fill the database.
  const expiresAt = new Date(Number(time) + 2 * MAX_CLOCK_DIFFERENCE_MS);
  if (!(await takeNonce(db, deviceId, nonce, expiresAt))) return null;
  await touchDevice(db, device, now);
  return device;
}

/** Reads the body, and refuses it if the phone did not sign exactly these bytes. */
export async function checkedBody(
  request: FastifyRequest,
  payload: AsyncIterable<unknown>,
): Promise<Readable & { receivedEncodedLength: number }> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of payload) {
    const bytes = Buffer.from(chunk as Uint8Array);
    size += bytes.length;
    if (size > MAX_BODY_BYTES) throw new ApiError("invalid_request");
    chunks.push(bytes);
  }
  const body = Buffer.concat(chunks);
  if (
    createHash("sha256").update(body).digest("base64url") !==
    request.headers[DEVICE_HEADERS.bodyHash]
  ) {
    throw new ApiError("unauthenticated");
  }
  // Fastify compares this length with the header `Content-Length`.
  return Object.assign(Readable.from(size > 0 ? [body] : []), { receivedEncodedLength: size });
}

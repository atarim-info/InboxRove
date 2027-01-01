/**
 * The contract between the phone app, the BFF and the API. The BFF (backend for frontend) is the
 * only part that the internet can reach. Both the BFF and the API refuse every other route.
 */
export const DEVICE_ROUTES = [
  "GET /api/accounts",
  "POST /api/accounts/:id/refresh",
  "POST /api/accounts/:id/acknowledgements",
  "GET /api/messages",
  "GET /api/messages/:id",
  "PATCH /api/messages/:id",
  "POST /api/messages/:id/text",
  "GET /api/messages/:id/text",
  "POST /api/auth/logout",
] as const;

/** A new phone has no key at the server yet, so it uses this route with the code of the owner. */
export const CONNECT_DEVICE_ROUTE = "POST /api/auth/devices";

export const DEVICE_HEADERS = {
  id: "x-device-id",
  /** Milliseconds since 1970, by the clock of the phone. */
  time: "x-device-time",
  /** A random text. The API accepts each one only one time. */
  nonce: "x-device-nonce",
  /** SHA-256 of the body in base64url, also for an empty body. */
  bodyHash: "x-device-body-hash",
  /** ECDSA with P-256 and SHA-256, as DER in base64url. */
  signature: "x-device-signature",
} as const;

export interface SignedRequest {
  readonly method: string;
  /** The path together with the query, exactly as sent. */
  readonly url: string;
  readonly deviceId: string;
  readonly time: string;
  readonly nonce: string;
  readonly bodyHash: string;
}

/** The text that the phone signs. No part can contain a line break. */
export function deviceSigningText(request: SignedRequest): string {
  const { method, url, deviceId, time, nonce, bodyHash } = request;
  return ["inboxrove-device-v1", method, url, deviceId, time, nonce, bodyHash].join("\n");
}

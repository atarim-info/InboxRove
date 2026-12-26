import { createHmac, timingSafeEqual } from "node:crypto";

/** What a token is for. A token is not valid in another context. */
export type TokenContext = readonly [purpose: string, ...values: (string | boolean | null)[]];

function sign(secret: string, context: TokenContext, body: string): Buffer {
  return createHmac("sha256", secret)
    .update(JSON.stringify([...context, body]))
    .digest();
}

/** Makes a token that the client can send back, but cannot change. The client can read it. */
export function createToken(secret: string, context: TokenContext, payload: unknown): string {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${body}.${sign(secret, context, body).toString("base64url")}`;
}

/** Returns the payload, or undefined if this server did not make the token for this context. */
export function readToken(secret: string, context: TokenContext, token: string): unknown {
  const [body = "", signature = "", ...rest] = token.split(".");
  const expected = sign(secret, context, body);
  const actual = Buffer.from(signature, "base64url");
  if (rest.length > 0 || actual.length !== expected.length) return undefined;
  if (!timingSafeEqual(actual, expected)) return undefined;
  return JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as unknown;
}

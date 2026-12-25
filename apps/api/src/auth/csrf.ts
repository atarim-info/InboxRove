import { createHmac, timingSafeEqual } from "node:crypto";

export const CSRF_HEADER = "x-csrf-token";

/**
 * CSRF (cross-site request forgery): another site makes the browser send a request with
 * the owner's cookie. Another site cannot read this token, so it cannot send it.
 * The token belongs to one session. The database does not need to store it.
 */
export function csrfTokenFor(sessionToken: string, sessionSecret: string): string {
  return createHmac("sha256", sessionSecret).update(`csrf:${sessionToken}`).digest("base64url");
}

export function isCsrfTokenValid(
  received: string | string[] | undefined,
  sessionToken: string,
  sessionSecret: string,
): boolean {
  if (typeof received !== "string") {
    return false;
  }
  const actual = Buffer.from(received);
  const expected = Buffer.from(csrfTokenFor(sessionToken, sessionSecret));
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

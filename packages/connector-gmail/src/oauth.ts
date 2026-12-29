import { createHash } from "node:crypto";
import { ConnectorError } from "@inboxrove/connector-contract";
import type { GoogleClient } from "./google-client.js";

const AUTHORIZATION_URL = "https://accounts.google.com/o/oauth2/v2/auth";

/**
 * The smallest scope that gives the snippet and the text. The sync asks only for metadata. The
 * client asks for a full message only when the owner opens it. InboxRove must not ask for another scope. See AGENTS.md.
 */
export const GMAIL_SCOPE = "https://www.googleapis.com/auth/gmail.readonly";

export interface AuthorizationRequest {
  readonly clientId: string;
  readonly redirectUri: string;
  /** Google sends this value back. It ties the answer to one account and one owner. */
  readonly state: string;
  /** A secret of this sign-in (PKCE). A stolen code is useless without it. */
  readonly verifier: string;
  /** The mail address of the account, if InboxRove knows it. Google then offers this account. */
  readonly loginHint?: string | undefined;
}

export function createAuthorizationUrl(request: AuthorizationRequest): string {
  const url = new URL(AUTHORIZATION_URL);
  url.search = new URLSearchParams({
    client_id: request.clientId,
    redirect_uri: request.redirectUri,
    response_type: "code",
    scope: GMAIL_SCOPE,
    state: request.state,
    code_challenge: createHash("sha256").update(request.verifier).digest("base64url"),
    code_challenge_method: "S256",
    // Google gives a refresh token only with these two values.
    access_type: "offline",
    prompt: "consent select_account",
    ...(request.loginHint && { login_hint: request.loginHint }),
  }).toString();
  return url.href;
}

/** What Google gives after the sign-in. The worker changes it into a refresh token. */
export interface SignInCode {
  readonly code: string;
  readonly verifier: string;
  readonly redirectUri: string;
}

type StoredSecret = SignInCode | { readonly refreshToken: string };

/** The text that the vault encrypts, until the worker has a refresh token. */
export function signInCodeSecret({ code, verifier, redirectUri }: SignInCode): string {
  return JSON.stringify({ code, verifier, redirectUri });
}

export interface TokenOptions {
  readonly clientId: string;
  readonly clientSecret: string;
  /** The decrypted secret of the account. */
  readonly secret: string;
  /**
   * Stores a new secret in place of the old one. Without it, the connector cannot use the code of
   * a new sign-in, because Google accepts that code only one time.
   */
  readonly saveSecret?: (secret: string) => Promise<void>;
}

/** Gives an access token. It is valid for about one hour, so it is only in memory. */
export async function getAccessToken(
  client: GoogleClient,
  { clientId, clientSecret, secret, saveSecret }: TokenOptions,
  signal: AbortSignal,
): Promise<string> {
  const stored = JSON.parse(secret) as StoredSecret;
  if (!saveSecret && !("refreshToken" in stored)) throw new ConnectorError("unavailable");
  const app = { client_id: clientId, client_secret: clientSecret };
  const grant: Record<string, string> =
    "refreshToken" in stored
      ? { grant_type: "refresh_token", refresh_token: stored.refreshToken }
      : {
          grant_type: "authorization_code",
          code: stored.code,
          code_verifier: stored.verifier,
          redirect_uri: stored.redirectUri,
        };
  const answer = (await client.requestToken({ ...app, ...grant }, signal)) as {
    readonly access_token?: unknown;
    readonly refresh_token?: unknown;
    readonly scope?: unknown;
  };
  const { access_token: accessToken, refresh_token: refreshToken, scope } = answer;
  if (typeof accessToken !== "string") throw new ConnectorError("unavailable");
  // The owner can remove the permission on the page of Google, or the sign-in is from a version with
  // another scope. More than this scope is a defect.
  if (typeof scope === "string" && scope !== GMAIL_SCOPE) throw new ConnectorError("auth_failed");
  if (typeof refreshToken === "string") {
    await saveSecret?.(JSON.stringify({ refreshToken }));
  } else if (!("refreshToken" in stored)) {
    throw new ConnectorError("auth_failed");
  }
  return accessToken;
}

import { createHmac, randomUUID } from "node:crypto";
import { createAuthorizationUrl, signInCodeSecret } from "@inboxrove/connector-gmail";
import { canUseGoogleSignIn, findAccount, reconnectAccount } from "@inboxrove/db";
import { encryptSecret } from "@inboxrove/vault";
import type { FastifyInstance } from "fastify";
import { ID_PARAMS, ownerIdOf } from "./accounts.js";
import type { AppOptions } from "./app.js";
import { ApiError } from "./errors.js";
import { createToken, readToken } from "./signed-token.js";

type SignInOptions = Pick<
  AppOptions,
  "connection" | "readKeys" | "sessionSecret" | "logger" | "gmail"
> & { readonly now: () => Date };

/** What the state says about one sign-in. The signature is only valid for one owner. */
interface SignInState {
  readonly accountId: string;
  /** A finished sign-in gives a new generation, so nobody can use the state again. */
  readonly generation: number;
  readonly expiresAt: number;
  /** Makes each state different, also in the same millisecond. */
  readonly nonce: string;
}

const STATE_TTL_MS = 10 * 60_000;
const MAX_CODE_LENGTH = 1_024;

/**
 * The Google sign-in of a Gmail account, or of an IMAP account that changes to it. The API never connects to Google: it stores the code
 * encrypted, and the worker gets the token with it.
 */
export function registerGoogleSignIn(app: FastifyInstance, options: SignInOptions): void {
  const { connection, readKeys, sessionSecret, logger, gmail, now } = options;
  const { db } = connection;
  // The verifier is a secret, and the state is not. Only this server can calculate it.
  const verifierFor = (state: string): string =>
    createHmac("sha256", sessionSecret).update(`google-verifier:${state}`).digest("base64url");

  /** Some browsers send the answer of Google two times. Each state gives one result. */
  const results = new Map<
    string,
    { readonly expiresAt: number; readonly isDone: Promise<boolean> }
  >();
  const finishOnce = async (
    state: string,
    expiresAt: number,
    finish: () => Promise<boolean>,
  ): Promise<boolean> => {
    for (const [key, result] of results) {
      if (result.expiresAt < now().getTime()) results.delete(key);
    }
    const known = results.get(state);
    if (known) return known.isDone;
    const isDone = finish();
    results.set(state, { expiresAt, isDone });
    try {
      return await isDone;
    } catch (error) {
      // For example, the database did not answer. The owner can try again.
      results.delete(state);
      throw error;
    }
  };

  app.post<{ Params: { id: string } }>(
    "/api/accounts/:id/authorize",
    { schema: { params: ID_PARAMS } },
    async (request) => {
      const ownerId = ownerIdOf(request);
      if (!gmail) throw new ApiError("google_not_configured");
      const account = await findAccount(db, ownerId, request.params.id);
      const canSignIn = account && account.lifecycle_state !== "deleting";
      if (!canSignIn || !canUseGoogleSignIn(account)) throw new ApiError("not_found");
      const payload: SignInState = {
        accountId: account.id,
        generation: account.generation,
        expiresAt: now().getTime() + STATE_TTL_MS,
        nonce: randomUUID(),
      };
      const state = createToken(sessionSecret, ["google-sign-in", ownerId], payload);
      const verifier = verifierFor(state);
      const loginHint = account.imap_config?.username;
      const authorizationUrl = createAuthorizationUrl({ ...gmail, state, verifier, loginHint });
      return { authorizationUrl };
    },
  );

  // This GET changes data without a CSRF token, because the browser comes from Google. The state
  // takes its place: another site cannot make one for this owner.
  app.get<{ Querystring: Record<string, unknown> }>(
    "/api/accounts/oauth/gmail/callback",
    async (request, reply) => {
      const ownerId = ownerIdOf(request);
      const { state, code } = request.query;
      const finish = async (): Promise<boolean> => {
        if (!gmail || typeof state !== "string" || typeof code !== "string") return false;
        if (code === "" || code.length > MAX_CODE_LENGTH) return false;
        const payload = readToken(sessionSecret, ["google-sign-in", ownerId], state) as
          SignInState | undefined;
        if (!payload || payload.expiresAt < now().getTime()) return false;
        const { accountId, generation } = payload;
        const { redirectUri } = gmail;
        return finishOnce(state, payload.expiresAt, async () => {
          const secret = signInCodeSecret({ code, verifier: verifierFor(state), redirectUri });
          const credential = encryptSecret(readKeys(), secret, { ownerId, accountId });
          const { status } = await reconnectAccount(
            connection,
            ownerId,
            accountId,
            generation,
            { connectorKind: "gmail", credential },
            now(),
          );
          if (status !== "ok") return false;
          logger.info({ requestId: request.id, accountId }, "Google sign-in stored");
          return true;
        });
      };
      const isDone = await finish();
      if (!isDone) logger.warn({ requestId: request.id }, "Google sign-in not finished");
      return reply.redirect(isDone ? "/accounts" : "/accounts?signin=failed");
    },
  );
}

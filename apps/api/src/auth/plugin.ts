import { createHmac, randomBytes } from "node:crypto";
import cookie from "@fastify/cookie";
import rateLimit from "@fastify/rate-limit";
import { CONNECT_DEVICE_ROUTE, DEVICE_ROUTES, type AppLogger } from "@inboxrove/core";
import {
  createOwnerSession,
  deleteDevice,
  deleteOwnerSession,
  findLocalOwner,
  deviceExpiry,
  findOwnerSession,
  type Db,
  type OwnerSession,
} from "@inboxrove/db";
import type { FastifyInstance } from "fastify";
import { ApiError, sendError } from "../errors.js";
import { CSRF_HEADER, csrfTokenFor, isCsrfTokenValid } from "./csrf.js";
import { authenticateDevice, checkedBody, isDeviceRequest } from "./device.js";
import { MAX_PASSWORD_LENGTH, verifyPassword } from "./password.js";

declare module "fastify" {
  interface FastifyRequest {
    /** Set on every route that is not public. */
    ownerSession: OwnerSession | null;
    /** Only for a request that a phone signed. */
    deviceId: string | null;
  }
}

export const SESSION_COOKIE = "inboxrove_session";
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const LOGIN_ATTEMPTS_PER_MINUTE = 10;

// Every other route needs a session. Add a route here only if a visitor may use it.
const PUBLIC_ROUTES = new Set([
  "GET /healthz",
  "GET /readyz",
  "GET /metrics",
  "POST /api/auth/login",
  CONNECT_DEVICE_ROUTE,
]);

// These methods must not change data. All other methods need the CSRF checks. One GET is an
// exception, and it has its own check: see google-sign-in.ts.
const ROUTES_FOR_DEVICES = new Set<string>(DEVICE_ROUTES);

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

export interface AuthOptions {
  readonly db: Db;
  readonly sessionSecret: string;
  readonly allowedOrigins: readonly string[];
  readonly logger: AppLogger;
  readonly now: () => Date;
}

/** Adds the session and CSRF checks to all routes of the app. Call it before you add routes. */
export async function registerAuth(app: FastifyInstance, options: AuthOptions): Promise<void> {
  const { db, sessionSecret, allowedOrigins, logger, now } = options;
  await app.register(cookie);
  await app.register(rateLimit, {
    global: false,
    errorResponseBuilder: () => new ApiError("rate_limited"),
  });

  // The database holds only this keyed hash, so a leaked backup cannot open a session.
  const hashToken = (token: string): string =>
    createHmac("sha256", sessionSecret).update(token).digest("base64url");
  const cookieOptions = { path: "/", httpOnly: true, secure: true, sameSite: "lax" } as const;

  const sessionBody = ({ ownerId, expiresAt }: OwnerSession, token: string) => ({
    ownerId,
    expiresAt: expiresAt.toISOString(),
    csrfToken: csrfTokenFor(token, sessionSecret),
  });

  app.decorateRequest("ownerSession", null);
  app.decorateRequest("deviceId", null);
  app.addHook("onRequest", async (request, reply) => {
    const isMutation = !SAFE_METHODS.has(request.method);
    const isOriginAllowed = allowedOrigins.includes(request.headers.origin ?? "");

    const route = `${request.method} ${request.routeOptions.url ?? ""}`;
    if (PUBLIC_ROUTES.has(route)) {
      // The phone app is not a browser, so it sends no origin.
      const isApp = route === CONNECT_DEVICE_ROUTE && request.headers.origin === undefined;
      if (isMutation && !isOriginAllowed && !isApp) {
        return sendError(request, reply, "csrf_rejected");
      }
      return;
    }

    // The cookie does not count here. The signature replaces the CSRF checks, because no other
    // website can make it.
    if (isDeviceRequest(request)) {
      const device = await authenticateDevice(db, request, now());
      if (!device) return sendError(request, reply, "unauthenticated");
      if (!ROUTES_FOR_DEVICES.has(route)) {
        logger.warn({ requestId: request.id, deviceId: device.id }, "Route refused for a device");
        return sendError(request, reply, "not_found");
      }
      request.ownerSession = { ownerId: device.owner_id, expiresAt: deviceExpiry(device) };
      request.deviceId = device.id;
      return;
    }

    const token = request.cookies[SESSION_COOKIE];
    request.ownerSession = token ? await findOwnerSession(db, hashToken(token), now()) : null;
    if (!token || !request.ownerSession) {
      return sendError(request, reply, "unauthenticated");
    }
    if (
      isMutation &&
      !(isOriginAllowed && isCsrfTokenValid(request.headers[CSRF_HEADER], token, sessionSecret))
    ) {
      logger.warn({ requestId: request.id }, "Request refused: wrong origin or CSRF token");
      return sendError(request, reply, "csrf_rejected");
    }
  });

  app.addHook("preParsing", async (request, _reply, payload) =>
    request.deviceId ? checkedBody(request, payload) : payload,
  );

  app.post<{ Body: { password: string } }>(
    "/api/auth/login",
    {
      config: { rateLimit: { max: LOGIN_ATTEMPTS_PER_MINUTE, timeWindow: "1 minute" } },
      schema: {
        body: {
          type: "object",
          required: ["password"],
          properties: {
            password: { type: "string", minLength: 1, maxLength: MAX_PASSWORD_LENGTH },
          },
        },
      },
    },
    async (request, reply) => {
      const owner = await findLocalOwner(db);
      if (!owner) {
        logger.warn({ requestId: request.id }, "Login refused: run pnpm owner:provision first");
        return sendError(request, reply, "invalid_credentials");
      }
      if (!(await verifyPassword(request.body.password, owner.passwordHash))) {
        logger.warn({ requestId: request.id }, "Login refused: wrong password");
        return sendError(request, reply, "invalid_credentials");
      }

      const token = randomBytes(32).toString("base64url");
      const createdAt = now();
      const expiresAt = new Date(createdAt.getTime() + SESSION_TTL_MS);
      const { ownerId } = owner;
      await createOwnerSession(db, { idHash: hashToken(token), ownerId, createdAt, expiresAt });
      logger.info({ requestId: request.id, ownerId }, "Login accepted");
      return reply
        .setCookie(SESSION_COOKIE, token, { ...cookieOptions, expires: expiresAt })
        .send(sessionBody({ ownerId, expiresAt }, token));
    },
  );

  app.get("/api/auth/session", async (request, reply) => {
    const token = request.cookies[SESSION_COOKIE];
    if (!token || !request.ownerSession) {
      return sendError(request, reply, "unauthenticated");
    }
    return sessionBody(request.ownerSession, token);
  });

  app.post("/api/auth/logout", async (request, reply) => {
    if (request.deviceId && request.ownerSession) {
      await deleteDevice(db, request.ownerSession.ownerId, request.deviceId);
      logger.info({ requestId: request.id, deviceId: request.deviceId }, "Device signed out");
      return reply.code(204).send();
    }
    const token = request.cookies[SESSION_COOKIE];
    if (!token || !request.ownerSession) {
      return sendError(request, reply, "unauthenticated");
    }
    await deleteOwnerSession(db, request.ownerSession.ownerId, hashToken(token));
    logger.info({ requestId: request.id }, "Logout");
    return reply.clearCookie(SESSION_COOKIE, cookieOptions).code(204).send();
  });
}

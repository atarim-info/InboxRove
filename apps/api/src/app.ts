import { createRequestId, type AppLogger } from "@inboxrove/core";
import type { Db } from "@inboxrove/db";
import Fastify, { type FastifyError, type FastifyInstance } from "fastify";
import { registerAuth } from "./auth/plugin.js";
import { sendError } from "./errors.js";

declare module "fastify" {
  interface FastifyInstance {
    /** All routes, so that a test can check the access rules of each one. */
    registeredRoutes: { readonly method: string; readonly url: string }[];
  }
}

export interface AppOptions {
  readonly db: Db;
  readonly sessionSecret: string;
  /** Web origins that may send requests that change data. */
  readonly allowedOrigins: readonly string[];
  readonly logger: AppLogger;
  readonly now?: () => Date;
}

export async function buildApp(options: AppOptions): Promise<FastifyInstance> {
  const { db, sessionSecret, allowedOrigins, logger, now = () => new Date() } = options;
  const app = Fastify({
    logger: false,
    genReqId: createRequestId,
    exposeHeadRoutes: false,
    // Fastify runs no hooks for an address that it cannot decode.
    frameworkErrors: (_err, request, reply) => {
      reply.header("cache-control", "no-store");
      sendError(request, reply, "invalid_request");
    },
  });

  app.decorate("registeredRoutes", []);
  app.addHook("onRoute", ({ method, url }) => {
    for (const name of [method].flat()) {
      app.registeredRoutes.push({ method: name, url });
    }
  });

  app.setNotFoundHandler((request, reply) => sendError(request, reply, "not_found"));
  app.setErrorHandler((err: FastifyError, request, reply) => {
    const status = err.statusCode ?? 500;
    if (status === 429) {
      return sendError(request, reply, "rate_limited");
    }
    if (status >= 400 && status < 500) {
      return sendError(request, reply, "invalid_request");
    }
    logger.error({ requestId: request.id, err }, "Request failed");
    return sendError(request, reply, "internal_error");
  });

  // Browsers and proxies must not keep account or message data.
  // This covers all addresses, because one address can have several encoded forms.
  app.addHook("onRequest", async (_request, reply) => {
    reply.header("cache-control", "no-store");
  });
  await registerAuth(app, { db, sessionSecret, allowedOrigins, logger, now });
  app.get("/healthz", async () => ({ status: "ok" }));
  return app;
}

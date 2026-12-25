import { createRequestId, type AppLogger } from "@inboxrove/core";
import type { Db } from "@inboxrove/db";
import Fastify, { type FastifyInstance } from "fastify";
import { registerAuth } from "./auth/plugin.js";
import { registerErrors, sendError } from "./errors.js";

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

  registerErrors(app, logger);

  // Browsers and proxies must not keep account or message data.
  // This covers all addresses, because one address can have several encoded forms.
  app.addHook("onRequest", async (_request, reply) => {
    reply.header("cache-control", "no-store");
  });
  await registerAuth(app, { db, sessionSecret, allowedOrigins, logger, now });
  app.get("/healthz", async () => ({ status: "ok" }));
  return app;
}

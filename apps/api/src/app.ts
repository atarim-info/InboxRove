import { createRequestId, type AppLogger } from "@inboxrove/core";
import type { DestinationPolicy } from "@inboxrove/connector-imap";
import type { DatabaseConnection } from "@inboxrove/db";
import type { Keyring } from "@inboxrove/vault";
import Fastify, { type FastifyInstance } from "fastify";
import { registerAccounts } from "./accounts.js";
import { registerAuth } from "./auth/plugin.js";
import { registerDevices } from "./devices.js";
import { registerErrors, sendError } from "./errors.js";
import { registerGoogleSignIn } from "./google-sign-in.js";
import { registerMessages } from "./messages.js";
import { registerOperations } from "./operations.js";

declare module "fastify" {
  interface FastifyInstance {
    /** All routes, so that a test can check the access rules of each one. */
    registeredRoutes: { readonly method: string; readonly url: string }[];
  }
}

export interface AppOptions {
  readonly connection: Pick<DatabaseConnection, "client" | "db">;
  /** Reads the keys again for each use, so that a key change needs no restart. */
  readonly readKeys: () => Keyring;
  readonly destinations: Pick<DestinationPolicy, "checkHost">;
  /** The registration of InboxRove at Google. Without it, the Google sign-in is off. */
  /** The address of the BFF, for the QR code of a phone. Without it, no phone can connect. */
  readonly phoneUrl?: string | undefined;
  readonly gmail?: { readonly clientId: string; readonly redirectUri: string } | undefined;
  readonly deletionLedgerPath: string;
  readonly sessionSecret: string;
  /** Signs the publication tokens and the page cursors. */
  readonly ackTokenSecret: string;
  /** Web origins that may send requests that change data. */
  readonly allowedOrigins: readonly string[];
  readonly logger: AppLogger;
  readonly now?: () => Date;
}

export async function buildApp(options: AppOptions): Promise<FastifyInstance> {
  const { connection, sessionSecret, allowedOrigins, logger, now = () => new Date() } = options;
  const { db } = connection;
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
  registerDevices(app, { ...options, now });
  registerAccounts(app, { ...options, now });
  registerGoogleSignIn(app, { ...options, now });
  registerMessages(app, options, now);
  registerOperations(app, { connection, now });
  return app;
}

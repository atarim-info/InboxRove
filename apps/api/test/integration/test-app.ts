import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createLogger } from "@inboxrove/core";
import { DestinationPolicy } from "@inboxrove/connector-imap";
import type { DatabaseConnection } from "@inboxrove/db";
import type { FastifyInstance } from "fastify";
import { SESSION_COOKIE, type AppOptions } from "../../src/index.js";

export const ORIGIN = "http://localhost:3000";
export const PASSWORD = "fixture-password-1";
export const ALLOWED_HOST = "imap.example.test";

const KEYS = new Map([[1, randomBytes(32)]]);

/** Settings for an app that does not read files or the environment. */
export function testOptions(
  connection: Pick<DatabaseConnection, "client" | "db">,
  overrides: Partial<AppOptions> = {},
): AppOptions {
  return {
    connection,
    readKeys: () => KEYS,
    destinations: new DestinationPolicy({ allowedHosts: [ALLOWED_HOST] }),
    deletionLedgerPath: join(tmpdir(), `inboxrove-ledger-${randomBytes(8).toString("hex")}.json`),
    sessionSecret: "s".repeat(32),
    allowedOrigins: [ORIGIN],
    logger: createLogger({ destination: { write: () => undefined } }),
    ...overrides,
  };
}

/** Signs in and returns the headers for the next requests. */
export async function signIn(app: FastifyInstance): Promise<Record<string, string>> {
  const response = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    headers: { origin: ORIGIN },
    payload: { password: PASSWORD },
  });
  return {
    origin: ORIGIN,
    "x-csrf-token": response.json<{ csrfToken: string }>().csrfToken,
    cookie: `${SESSION_COOKIE}=${response.cookies[0]?.value}`,
  };
}

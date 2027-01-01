import { randomUUID } from "node:crypto";
import type { Account, AccountSetup } from "@inboxrove/api-types";
import {
  MESSAGE_LIMIT,
  WINDOW_DAYS,
  canUseGoogleSignIn,
  createGmailAccount,
  createImapAccount,
  describeHealth,
  disconnectAccount,
  listAccounts,
  reconnectAccount,
  updateAccount,
  type MailAccountDoc,
} from "@inboxrove/db";
import { encryptSecret } from "@inboxrove/vault";
import type { FastifyInstance, FastifyRequest } from "fastify";
import type { AppOptions } from "./app.js";
import { ApiError } from "./errors.js";

type AccountOptions = Pick<
  AppOptions,
  "connection" | "readKeys" | "destinations" | "deletionLedgerPath" | "logger" | "gmail"
> & { readonly now: () => Date };

const LABEL = { type: "string", minLength: 1, maxLength: 100, pattern: "\\S" };
/** A control character could change the IMAP command that has this text. */
const oneLine = (maxLength: number) => ({
  type: "string",
  minLength: 1,
  maxLength,
  pattern: "^[^\\u0000-\\u001f\\u007f]+$",
});
export const ID_PARAMS = {
  type: "object",
  required: ["id"],
  properties: { id: { type: "string", format: "uuid" } },
};

export function ownerIdOf(request: FastifyRequest): string {
  if (!request.ownerSession) throw new ApiError("unauthenticated");
  return request.ownerSession.ownerId;
}

export function toAccount(doc: MailAccountDoc, now: Date): Account {
  return {
    id: doc.id,
    label: doc.label,
    connectorKind: doc.connector_kind,
    username: doc.imap_config?.username ?? null,
    lifecycleState: doc.lifecycle_state,
    generation: doc.generation,
    health: describeHealth(doc, now),
    lastSuccessAt: doc.last_success_at?.toISOString() ?? null,
    nextDueAt: doc.next_due_at?.toISOString() ?? null,
    coverage: {
      days: WINDOW_DAYS,
      maxMessages: MESSAGE_LIMIT,
      isTruncated: doc.is_truncated ?? false,
    },
    capabilities: {
      hasSnippet: true,
      hasExternalUrl: false,
      canUseGoogleSignIn: canUseGoogleSignIn(doc),
    },
  };
}

export function registerAccounts(app: FastifyInstance, options: AccountOptions): void {
  const { connection, readKeys, destinations, deletionLedgerPath, logger, gmail, now } = options;
  const { db } = connection;

  app.get("/api/accounts", async (request) => {
    const accounts = await listAccounts(db, ownerIdOf(request));
    return { accounts: accounts.map((account) => toAccount(account, now())) };
  });

  app.post<{ Body: AccountSetup }>(
    "/api/accounts",
    {
      schema: {
        body: {
          type: "object",
          required: ["connectorKind", "label"],
          properties: { connectorKind: { enum: ["imap", "gmail"] }, label: LABEL },
          if: { properties: { connectorKind: { const: "imap" } } },
          then: {
            required: ["host", "port", "username", "password"],
            properties: {
              host: oneLine(253),
              port: { type: "integer", minimum: 1, maximum: 65_535 },
              username: oneLine(320),
              password: oneLine(1_024),
            },
          },
        },
      },
    },
    async (request, reply) => {
      const ownerId = ownerIdOf(request);
      const { body } = request;
      const id = randomUUID();
      const label = body.label.trim();
      if (body.connectorKind === "gmail") {
        if (!gmail) throw new ApiError("google_not_configured");
        const account = await createGmailAccount(db, ownerId, { id, label }, now());
        logger.info({ requestId: request.id, accountId: id }, "Account added");
        return reply.code(201).send(toAccount(account, now()));
      }
      const { port, username, password } = body;
      const host = body.host.trim().toLowerCase();
      try {
        destinations.checkHost(host);
      } catch {
        throw new ApiError("host_not_allowed");
      }
      const credential = encryptSecret(readKeys(), password, { ownerId, accountId: id });
      const account = await createImapAccount(
        connection,
        ownerId,
        { id, label, config: { host, port, username }, credential },
        now(),
      );
      logger.info({ requestId: request.id, accountId: id }, "Account added");
      return reply.code(201).send(toAccount(account, now()));
    },
  );

  app.patch<{
    Params: { id: string };
    Body: { generation: number; label?: string; paused?: boolean };
  }>(
    "/api/accounts/:id",
    {
      schema: {
        params: ID_PARAMS,
        body: {
          type: "object",
          required: ["generation"],
          anyOf: [{ required: ["label"] }, { required: ["paused"] }],
          properties: {
            generation: { type: "integer", minimum: 1 },
            label: LABEL,
            paused: { type: "boolean" },
          },
        },
      },
    },
    async (request) => {
      const { generation, label, paused } = request.body;
      const { id } = request.params;
      const result = await updateAccount(
        db,
        ownerIdOf(request),
        id,
        generation,
        { label: label?.trim(), paused },
        now(),
      );
      if (result.status !== "ok") throw new ApiError(result.status);
      logger.info({ requestId: request.id, accountId: id, paused }, "Account changed");
      return toAccount(result.account, now());
    },
  );

  app.post<{
    Params: { id: string };
    Body: { generation: number; username?: string; password?: string };
  }>(
    "/api/accounts/:id/reconnect",
    {
      schema: {
        params: ID_PARAMS,
        body: {
          type: "object",
          required: ["generation"],
          anyOf: [{ required: ["username"] }, { required: ["password"] }],
          properties: {
            generation: { type: "integer", minimum: 1 },
            username: oneLine(320),
            password: oneLine(1_024),
          },
        },
      },
    },
    async (request) => {
      const ownerId = ownerIdOf(request);
      const { id } = request.params;
      const { generation, username, password } = request.body;
      const credential =
        password === undefined
          ? undefined
          : encryptSecret(readKeys(), password, { ownerId, accountId: id });
      const result = await reconnectAccount(
        connection,
        ownerId,
        id,
        generation,
        { connectorKind: "imap", credential, username },
        now(),
      );
      if (result.status === "username_locked") throw new ApiError("invalid_request");
      if (result.status !== "ok") throw new ApiError(result.status);
      logger.info({ requestId: request.id, accountId: id }, "Account has a new sign-in");
      return toAccount(result.account, now());
    },
  );

  app.delete<{ Params: { id: string } }>(
    "/api/accounts/:id",
    { schema: { params: ID_PARAMS } },
    async (request, reply) => {
      const { id } = request.params;
      if (!(await disconnectAccount(connection, deletionLedgerPath, ownerIdOf(request), id))) {
        throw new ApiError("not_found");
      }
      logger.info({ requestId: request.id, accountId: id }, "Account disconnected");
      return reply.code(204).send();
    },
  );
}

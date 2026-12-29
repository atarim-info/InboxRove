import type { Message, MessageText } from "@inboxrove/api-types";
import {
  acknowledgeAccount,
  countNewMessagesOf,
  findAccount,
  findMessage,
  findMessageText,
  listMessages,
  markImportant,
  requestMessageText,
  type MailAccountDoc,
  type MailMessageDoc,
  type MessagePosition,
  type MessageTextState,
} from "@inboxrove/db";
import type { FastifyInstance } from "fastify";
import { ID_PARAMS, ownerIdOf } from "./accounts.js";
import type { AppOptions } from "./app.js";
import { ApiError } from "./errors.js";
import { createPublicationToken, readPublicationToken } from "./publication-token.js";
import { createToken, readToken, type TokenContext } from "./signed-token.js";

interface ListQuery {
  readonly accountId?: string;
  readonly unread?: boolean;
  readonly important?: boolean;
  readonly q?: string;
  readonly cursor?: string;
  readonly limit: number;
}

function toMessage(doc: MailMessageDoc, account: MailAccountDoc): Message {
  return {
    id: doc.id,
    accountId: doc.account_id,
    receivedAt: doc.received_at.toISOString(),
    dateIsFallback: doc.date_is_fallback ?? false,
    from: doc.from,
    to: doc.to,
    subject: doc.subject,
    snippet: doc.snippet ?? null,
    unread: doc.unread,
    isImportant: doc.is_important ?? false,
    isNew: doc.first_seen_sequence.greaterThan(account.ack_sequence),
    messageId: doc.message_id ?? null,
    externalUrl: doc.external_url ?? null,
  };
}

function toMessageText(state: MessageTextState): MessageText {
  return {
    status: state.status,
    text: state.status === "ready" ? state.text : null,
    isCut: state.status === "ready" && state.isCut,
    links: state.status === "ready" ? [...state.links] : [],
    problem: state.status === "failed" ? state.problem : null,
  };
}

export function registerMessages(
  app: FastifyInstance,
  { connection: { db }, ackTokenSecret }: Pick<AppOptions, "connection" | "ackTokenSecret">,
  now: () => Date,
): void {
  /** Both parts belong to this owner, and the account is not disconnected. */
  const findOwned = async (ownerId: string, messageId: string) => {
    const message = await findMessage(db, ownerId, messageId);
    const account = message && (await findAccount(db, ownerId, message.account_id));
    if (!account || account.lifecycle_state === "deleting") throw new ApiError("not_found");
    return { message, account };
  };

  const readCursor = (context: TokenContext, cursor: string): MessagePosition => {
    const position = readToken(ackTokenSecret, context, cursor) as [number, string] | undefined;
    if (!position) throw new ApiError("invalid_request");
    return { receivedAt: new Date(position[0]), id: position[1] };
  };

  app.get<{ Querystring: ListQuery }>(
    "/api/messages",
    {
      schema: {
        querystring: {
          type: "object",
          properties: {
            accountId: { type: "string", format: "uuid" },
            unread: { type: "boolean" },
            important: { type: "boolean" },
            q: { type: "string", minLength: 1, maxLength: 200 },
            cursor: { type: "string", minLength: 1, maxLength: 1_024 },
            limit: { type: "integer", minimum: 1, maximum: 100, default: 50 },
          },
        },
      },
    },
    async (request) => {
      const ownerId = ownerIdOf(request);
      const { accountId, unread, important, q, cursor, limit } = request.query;
      // The limit is not here, so a client can change the size of the next page.
      const context = [
        "cursor",
        ownerId,
        accountId ?? null,
        unread ?? null,
        important ?? null,
        q ?? null,
      ] as const;
      const after = cursor === undefined ? undefined : readCursor(context, cursor);

      const page = await listMessages(db, ownerId, {
        accountId,
        unread,
        important,
        text: q,
        after,
        limit,
      });
      if (!page) throw new ApiError("not_found");
      const accounts = new Map(page.accounts.map(({ account }) => [account.id, account]));
      return {
        messages: page.messages.flatMap((message) => {
          const account = accounts.get(message.account_id);
          return account ? [toMessage(message, account)] : [];
        }),
        nextCursor:
          page.next &&
          createToken(ackTokenSecret, context, [page.next.receivedAt.getTime(), page.next.id]),
        accounts: page.accounts.map(({ account, newCount, unreadCount, totalCount }) => ({
          accountId: account.id,
          newCount,
          unreadCount,
          totalCount,
          publicationToken: createPublicationToken(ackTokenSecret, account),
        })),
      };
    },
  );

  app.get<{ Params: { id: string } }>(
    "/api/messages/:id",
    { schema: { params: ID_PARAMS } },
    async (request) => {
      const { message, account } = await findOwned(ownerIdOf(request), request.params.id);
      return toMessage(message, account);
    },
  );

  // The star stays in InboxRove. No request goes to the provider.
  app.patch<{ Params: { id: string }; Body: { isImportant: boolean } }>(
    "/api/messages/:id",
    {
      schema: {
        params: ID_PARAMS,
        body: {
          type: "object",
          required: ["isImportant"],
          properties: { isImportant: { type: "boolean" } },
        },
      },
    },
    async (request) => {
      const ownerId = ownerIdOf(request);
      const { message, account } = await findOwned(ownerId, request.params.id);
      const changed = await markImportant(db, ownerId, message.id, request.body.isImportant);
      // The worker removed the message between the two steps.
      if (!changed) throw new ApiError("not_found");
      return toMessage(changed, account);
    },
  );

  // Only the worker connects to the provider, so the text comes some seconds later.
  app.post<{ Params: { id: string } }>(
    "/api/messages/:id/text",
    { schema: { params: ID_PARAMS } },
    async (request, reply) => {
      const { message, account } = await findOwned(ownerIdOf(request), request.params.id);
      const state = await requestMessageText(db, message, account, now());
      return reply.code(202).send(toMessageText(state));
    },
  );

  app.get<{ Params: { id: string } }>(
    "/api/messages/:id/text",
    { schema: { params: ID_PARAMS } },
    async (request) => {
      const ownerId = ownerIdOf(request);
      const { message } = await findOwned(ownerId, request.params.id);
      const state = await findMessageText(db, ownerId, message.id, now());
      if (!state) throw new ApiError("not_found");
      return toMessageText(state);
    },
  );

  app.post<{ Params: { id: string }; Body: { publicationToken: string } }>(
    "/api/accounts/:id/acknowledgements",
    {
      schema: {
        params: ID_PARAMS,
        body: {
          type: "object",
          required: ["publicationToken"],
          properties: { publicationToken: { type: "string", minLength: 1, maxLength: 1_024 } },
        },
      },
    },
    async (request) => {
      const ownerId = ownerIdOf(request);
      const { id } = request.params;
      const current = await findAccount(db, ownerId, id);
      if (!current) throw new ApiError("not_found");
      const seen = readPublicationToken(ackTokenSecret, current, request.body.publicationToken);
      if (!seen) throw new ApiError("invalid_request");
      const result = await acknowledgeAccount(db, ownerId, id, seen);
      if (result.status !== "ok") throw new ApiError(result.status);
      return { accountId: id, newCount: await countNewMessagesOf(db, result.account) };
    },
  );
}

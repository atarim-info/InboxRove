import { randomUUID } from "node:crypto";
import process from "node:process";
import { createLogger } from "@inboxrove/core";
import {
  COLLECTIONS,
  connectDatabase,
  findAccount,
  findMessage,
  migrateDatabase,
  ownerCollection,
  provisionLocalOwner,
  type DatabaseConnection,
} from "@inboxrove/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp, hashPassword, sendError, SESSION_COOKIE } from "../../src/index.js";

const mongoUri = process.env.MONGO_URI ?? "mongodb://127.0.0.1:27017/?replicaSet=rs0";
const ORIGIN = "http://localhost:3000";
const PASSWORD = "fixture-password-1";

interface Ids {
  readonly account: string;
  readonly message: string;
}

/** Tells which kind of ID a route takes. Add a line here for each new kind of route. */
const ID_KINDS: Readonly<Record<string, keyof Ids>> = {
  "/api/accounts/:id": "account",
  "/api/messages/:id": "message",
  "/api/test/accounts/:id": "account",
  "/api/test/messages/:id": "message",
};

const idKindOf = (url: string) =>
  Object.entries(ID_KINDS).find(([prefix]) => url === prefix || url.startsWith(`${prefix}/`))?.[1];

describe("Owner scoping of all routes with an ID", () => {
  let connection: DatabaseConnection;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let headers: Record<string, string>;
  let own: Ids;
  let foreign: Ids;

  const addMail = async (ownerId: string): Promise<Ids> => {
    const ids = { account: randomUUID(), message: randomUUID() };
    await connection.db.collection(COLLECTIONS.mailAccount).insertOne({
      id: ids.account,
      owner_id: ownerId,
      connector_kind: "imap",
      label: "Fixture",
      lifecycle_state: "active",
      generation: 1,
      fence_revision: 0,
      sync_sequence: 0n,
      ack_sequence: 0n,
    });
    await connection.db.collection(COLLECTIONS.mailMessage).insertOne({
      id: ids.message,
      owner_id: ownerId,
      account_id: ids.account,
      source_epoch: "1",
      source_key: "1",
      received_at: new Date(),
      first_observed_at: new Date(),
      from: "sender@example.test",
      to: "alice@example.test",
      subject: "Fixture",
      unread: true,
      first_seen_sequence: 1n,
    });
    return ids;
  };

  beforeAll(async () => {
    connection = await connectDatabase(mongoUri, "inboxrove_owner_scope_api_test");
    const { db } = connection;
    await db.dropDatabase();
    await migrateDatabase(db);
    const { ownerId } = await provisionLocalOwner(connection, await hashPassword(PASSWORD));
    const otherOwnerId = randomUUID();
    await db.collection(COLLECTIONS.owner).insertOne({
      id: otherOwnerId,
      issuer: "test",
      subject: "other",
      created_at: new Date(),
    });
    own = await addMail(ownerId);
    foreign = await addMail(otherOwnerId);

    app = await buildApp({
      db,
      sessionSecret: "s".repeat(32),
      allowedOrigins: [ORIGIN],
      logger: createLogger({ destination: { write: () => undefined } }),
    });
    // The product has no route with an ID yet. These test routes show that the check works.
    app.get<{ Params: { id: string } }>("/api/test/accounts/:id", async (request, reply) => {
      const account = await findAccount(db, request.ownerSession?.ownerId ?? "", request.params.id);
      return account ? { id: account.id } : sendError(request, reply, "not_found");
    });
    app.get<{ Params: { id: string } }>("/api/test/messages/:id", async (request, reply) => {
      const message = await findMessage(db, request.ownerSession?.ownerId ?? "", request.params.id);
      return message ? { id: message.id } : sendError(request, reply, "not_found");
    });
    app.patch<{ Params: { id: string } }>("/api/test/accounts/:id", async (request, reply) => {
      const { matchedCount } = await ownerCollection(
        db,
        COLLECTIONS.mailAccount,
        request.ownerSession?.ownerId ?? "",
      ).updateOne({ id: request.params.id }, { $set: { label: "changed" } });
      return matchedCount ? { id: request.params.id } : sendError(request, reply, "not_found");
    });

    const res = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { origin: ORIGIN },
      payload: { password: PASSWORD },
    });
    headers = {
      origin: ORIGIN,
      "x-csrf-token": res.json().csrfToken,
      cookie: `${SESSION_COOKIE}=${res.cookies[0]?.value}`,
    };
  });

  afterAll(async () => {
    await app.close();
    await connection.db.dropDatabase();
    await connection.close();
  });

  it("returns the same 404 for a missing ID and for an ID of another owner", async () => {
    const routes = app.registeredRoutes.filter(({ url }) => /[:*]/.test(url));
    expect(routes.length).toBeGreaterThanOrEqual(3);

    for (const { method, url } of routes) {
      const name = `${method} ${url}`;
      const kind = idKindOf(url);
      if (!kind) {
        throw new Error(`Add the route ${name} to ID_KINDS`);
      }
      const call = async (id: string) => {
        const res = await app.inject({
          method: method as "GET",
          url: url.replace(":id", id),
          headers,
        });
        const { requestId, ...body } = res.json();
        expect(requestId, name).toEqual(expect.any(String));
        const { "cache-control": cacheControl, "content-length": length } = res.headers;
        return { status: res.statusCode, body, cacheControl, length };
      };
      const notYours = await call(foreign[kind]);
      expect(notYours, name).toMatchObject({ status: 404, body: { code: "not_found" } });
      expect(notYours, name).toEqual(await call(randomUUID()));
    }
  });

  it("does not change the data of another owner, but finds the owner's own data", async () => {
    const patch = (id: string) =>
      app.inject({ method: "PATCH", url: `/api/test/accounts/${id}`, headers });
    const label = async (id: string) =>
      (await connection.db.collection(COLLECTIONS.mailAccount).findOne({ id }))?.label;

    expect((await patch(foreign.account)).statusCode).toBe(404);
    expect(await label(foreign.account)).toBe("Fixture");
    expect((await patch(own.account)).statusCode).toBe(200);
    expect(await label(own.account)).toBe("changed");
    const res = await app.inject({ url: `/api/test/messages/${own.message}`, headers });
    expect(res.json()).toEqual({ id: own.message });
  });
});

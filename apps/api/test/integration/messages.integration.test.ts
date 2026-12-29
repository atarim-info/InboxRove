import { randomUUID } from "node:crypto";
import process from "node:process";
import type { Message } from "@inboxrove/api-types";
import {
  COLLECTIONS,
  connectDatabase,
  decodeInt64,
  migrateDatabase,
  provisionLocalOwner,
  claimTextRequest,
  finishTextRequest,
  type DatabaseConnection,
  type MailAccountDoc,
  type MailMessageDoc,
} from "@inboxrove/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp, hashPassword } from "../../src/index.js";
import { PASSWORD, addMail, signIn, testAccount, testMessage, testOptions } from "./test-app.js";

const mongoUri = process.env.MONGO_URI ?? "mongodb://127.0.0.1:27017/?replicaSet=rs0";
const START = Date.parse("2026-11-10T12:00:00.000Z");

interface Page {
  readonly messages: Message[];
  readonly nextCursor: string | null;
  readonly accounts: {
    accountId: string;
    newCount: number;
    unreadCount: number;
    totalCount: number;
    publicationToken: string;
  }[];
}

describe("Message routes", () => {
  let connection: DatabaseConnection;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let headers: Record<string, string>;
  let ownerId: string;

  const get = (url: string, query: Record<string, string> = {}) =>
    app.inject({ url, query, headers });
  const list = async (query: Record<string, string> = {}): Promise<Page> => {
    const response = await get("/api/messages", query);
    expect(response.statusCode, response.body).toBe(200);
    return response.json<Page>();
  };
  const subjects = async (query: Record<string, string>) =>
    (await list(query)).messages.map(({ subject }) => subject);
  /** Adds one message for each entry, the newest first. */
  const add = async (
    account: MailAccountDoc,
    fields: readonly Partial<Omit<MailMessageDoc, "owner_id">>[],
  ) => {
    const docs = fields.map((item, index) =>
      testMessage(account, { received_at: new Date(START - index * 60_000), ...item }),
    );
    await addMail(connection, account, docs);
    return docs;
  };

  beforeAll(async () => {
    connection = await connectDatabase(mongoUri, "inboxrove_messages_test");
    await connection.db.dropDatabase();
    await migrateDatabase(connection.db);
    ({ ownerId } = await provisionLocalOwner(connection, await hashPassword(PASSWORD)));
    app = await buildApp(testOptions(connection));
    headers = await signIn(app);
  });
  beforeEach(async () => {
    await connection.db.collection(COLLECTIONS.mailAccount).deleteMany({});
    await connection.db.collection(COLLECTIONS.mailMessage).deleteMany({});
  });
  afterAll(async () => {
    await app.close();
    await connection.db.dropDatabase();
    await connection.close();
  });

  it("lists the messages of all accounts, the newest first, with the new counts", async () => {
    const first = testAccount(ownerId, { ack_sequence: decodeInt64("1") });
    const second = testAccount(ownerId, { created_at: new Date(Date.now() + 1_000) });
    await add(first, [
      { subject: "1", first_seen_sequence: decodeInt64("2") },
      { subject: "3", received_at: new Date(START - 120_000), unread: false },
    ]);
    await add(second, [{ subject: "2", received_at: new Date(START - 60_000) }]);
    await add(testAccount(randomUUID()), [{ subject: "of another owner" }]);
    await add(testAccount(ownerId, { lifecycle_state: "deleting" }), [{ subject: "deleted" }]);

    const page = await list();
    expect(page.messages.map(({ subject, isNew }) => [subject, isNew])).toEqual([
      ["1", true],
      ["2", true],
      ["3", false],
    ]);
    expect(page.nextCursor).toBeNull();
    expect(page.accounts).toEqual([
      {
        accountId: first.id,
        newCount: 1,
        unreadCount: 1,
        totalCount: 2,
        publicationToken: expect.any(String),
      },
      {
        accountId: second.id,
        newCount: 1,
        unreadCount: 1,
        totalCount: 1,
        publicationToken: expect.any(String),
      },
    ]);
  });

  it("shows no message twice and misses none while new messages arrive", async () => {
    const account = testAccount(ownerId);
    // Groups of messages have the same time, so the ID decides their order.
    const docs = await add(
      account,
      Array.from({ length: 23 }, (_, index) => ({
        received_at: new Date(START - Math.floor(index / 5) * 60_000),
      })),
    );
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: Page = await list({ limit: "4", ...(cursor && { cursor }) });
      seen.push(...page.messages.map(({ id }) => id));
      cursor = page.nextCursor;
      await connection.db
        .collection<MailMessageDoc>(COLLECTIONS.mailMessage)
        .insertOne(testMessage(account, { received_at: new Date(START + seen.length * 1_000) }));
    } while (cursor);
    const expected = [...docs].sort(
      (a, b) => b.received_at.getTime() - a.received_at.getTime() || (a.id < b.id ? 1 : -1),
    );
    expect(seen).toEqual(expected.map(({ id }) => id));
  });

  it("refuses a cursor from another filter and a changed cursor", async () => {
    const account = testAccount(ownerId);
    await add(account, [{}, {}, {}]);
    const { nextCursor } = await list({ limit: "1", unread: "true" });
    if (!nextCursor) throw new Error("There is no next page");
    expect((await list({ limit: "2", unread: "true", cursor: nextCursor })).messages).toHaveLength(
      2,
    );
    for (const query of [
      { cursor: nextCursor },
      { cursor: nextCursor, unread: "false" },
      { cursor: nextCursor, unread: "true", accountId: account.id },
      { cursor: nextCursor, unread: "true", q: "fixture" },
      { cursor: `x${nextCursor}`, unread: "true" },
      { cursor: "x", unread: "true" },
    ]) {
      const response = await get("/api/messages", query);
      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ code: "invalid_request" });
    }
  });

  it("combines the search with the other filters", async () => {
    const first = testAccount(ownerId);
    const second = testAccount(ownerId);
    await add(first, [
      { subject: "Invoice for the garden", from: "Zoë <zoe@shop.test>" },
      { subject: "Garden party", unread: false },
      { subject: "Other", to: "garden-club@example.test" },
    ]);
    await add(second, [{ subject: "GARDEN", received_at: new Date(START + 1) }]);

    expect(await subjects({ q: "garden" })).toEqual([
      "GARDEN",
      "Invoice for the garden",
      "Garden party",
      "Other",
    ]);
    expect(await subjects({ q: "garden invoice" })).toEqual(["Invoice for the garden"]);
    expect(await subjects({ q: "zoe@shop.test the" })).toEqual(["Invoice for the garden"]);
    expect(await subjects({ q: "garden", unread: "false" })).toEqual(["Garden party"]);
    expect(await subjects({ q: "garden", accountId: second.id })).toEqual(["GARDEN"]);
    // These characters have a special function in a MongoDB text search.
    expect(await subjects({ q: '-garden "party' })).toEqual(["Garden party"]);
    expect(await subjects({ q: "-" })).toEqual([]);
    expect(await subjects({ q: "nothing" })).toEqual([]);

    const { messages, nextCursor } = await list({ q: "garden", limit: "3" });
    expect(messages).toHaveLength(3);
    expect(await subjects({ q: "garden", limit: "3", cursor: String(nextCursor) })).toEqual([
      "Other",
    ]);
  });

  describe("The star", () => {
    const star = (id: string | undefined, payload: object, sent = headers) =>
      app.inject({ method: "PATCH", url: `/api/messages/${id}`, headers: sent, payload });

    it("marks a message, and the filter finds it together with the other filters", async () => {
      const first = testAccount(ownerId);
      const second = testAccount(ownerId);
      const [one, two] = await add(first, [
        { subject: "One" },
        { subject: "Two", unread: false },
        { subject: "Three" },
      ]);
      const [four] = await add(second, [{ subject: "Four", received_at: new Date(START - 9e6) }]);
      for (const message of [one, two, four]) {
        const response = await star(message?.id, { isImportant: true });
        expect(response.statusCode, response.body).toBe(200);
        expect(response.json()).toMatchObject({ id: message?.id, isImportant: true });
      }
      expect(await subjects({ important: "true" })).toEqual(["One", "Two", "Four"]);
      expect(await subjects({ important: "false" })).toEqual(["Three"]);
      expect(await subjects({ important: "true", unread: "true" })).toEqual(["One", "Four"]);
      expect(await subjects({ important: "true", accountId: second.id })).toEqual(["Four"]);
      expect(await subjects({ important: "true", q: "two" })).toEqual(["Two"]);

      const { nextCursor } = await list({ important: "true", limit: "2" });
      const cursor = String(nextCursor);
      expect(await subjects({ important: "true", cursor })).toEqual(["Four"]);
      expect((await get("/api/messages", { cursor })).statusCode).toBe(400);

      expect((await star(one?.id, { isImportant: false })).json()).toMatchObject({
        isImportant: false,
      });
      expect(await subjects({ important: "true" })).toEqual(["Two", "Four"]);
    });

    it("refuses a wrong body, a request without the token, and another owner", async () => {
      const [message] = await add(testAccount(ownerId), [{}]);
      const [foreign] = await add(testAccount(randomUUID()), [{}]);
      expect((await star(message?.id, {})).statusCode).toBe(400);
      const withoutToken = { ...headers, "x-csrf-token": "" };
      expect((await star(message?.id, { isImportant: true }, withoutToken)).statusCode).toBe(403);
      expect((await star(foreign?.id, { isImportant: true })).statusCode).toBe(404);
      expect(await subjects({ important: "true" })).toEqual([]);
    });
  });

  it("does not find the text of a snippet", async () => {
    await add(testAccount(ownerId), [{ snippet: "hidden words" }]);
    expect(await subjects({ q: "hidden" })).toEqual([]);
  });

  it.each([{ limit: "0" }, { limit: "101" }, { unread: "x" }, { q: "" }, { accountId: "x" }])(
    "refuses the query %o",
    async (query) => {
      expect((await get("/api/messages", query as Record<string, string>)).statusCode).toBe(400);
    },
  );

  it("gives a 404 for an account that the owner does not have", async () => {
    const foreign = testAccount(randomUUID());
    await add(foreign, [{}]);
    for (const accountId of [foreign.id, randomUUID()]) {
      expect((await get("/api/messages", { accountId })).statusCode).toBe(404);
    }
  });

  it("returns one message, and no field that the client must not know", async () => {
    const [message] = await add(testAccount(ownerId), [{ snippet: "Text" }]);
    const response = await get(`/api/messages/${message?.id}`);
    expect(response.json()).toEqual((await list()).messages[0]);
    expect(response.json()).toMatchObject({ id: message?.id, snippet: "Text", isNew: true });
    expect(response.body).not.toMatch(/source_|owner|sequence/);
  });

  describe("The full text", () => {
    const ask = (id: string | undefined) =>
      app.inject({ method: "POST", url: `/api/messages/${id}/text`, headers });
    const nothing = { text: null, isCut: false, links: [], problem: null };

    it("asks the worker one time, and then gives the text", async () => {
      const [message] = await add(testAccount(ownerId), [{}]);
      const url = `/api/messages/${message?.id}/text`;
      expect((await get(url)).statusCode).toBe(404);
      const first = await ask(message?.id);
      expect(first.statusCode).toBe(202);
      expect(first.json()).toEqual({ status: "loading", ...nothing });
      expect((await get(url)).json()).toEqual({ status: "loading", ...nothing });

      const claim = await claimTextRequest(connection.db, new Date());
      expect(claim?.message_id).toBe(message?.id);
      const state = {
        status: "ready",
        text: "<b>One</b>\nTwo",
        isCut: true,
        links: [{ start: 11, end: 14, url: "https://a.test/" }],
      } as const;
      if (claim) await finishTextRequest(connection.db, claim, state, new Date());
      expect((await get(url)).json()).toEqual({ ...state, problem: null });
      expect((await ask(message?.id)).json()).toEqual({ ...state, problem: null });
      expect(await claimTextRequest(connection.db, new Date())).toBeNull();
    });

    it("gives a reason for a paused account", async () => {
      const [message] = await add(testAccount(ownerId, { lifecycle_state: "paused" }), [{}]);
      const answer = { ...nothing, status: "failed", problem: "account_not_active" };
      expect((await ask(message?.id)).json()).toEqual(answer);
    });

    it("gives a 404 for a message of another owner", async () => {
      const [message] = await add(testAccount(randomUUID()), [{}]);
      expect((await ask(message?.id)).statusCode).toBe(404);
      expect((await get(`/api/messages/${message?.id}/text`)).statusCode).toBe(404);
      expect(await claimTextRequest(connection.db, new Date())).toBeNull();
    });
  });
});

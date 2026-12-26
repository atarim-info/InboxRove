import { performance } from "node:perf_hooks";
import process from "node:process";
import {
  connectDatabase,
  decodeInt64,
  migrateDatabase,
  provisionLocalOwner,
  type DatabaseConnection,
} from "@inboxrove/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp, hashPassword } from "../../src/index.js";
import { PASSWORD, addMail, signIn, testAccount, testMessage, testOptions } from "./test-app.js";

const mongoUri = process.env.MONGO_URI ?? "mongodb://127.0.0.1:27017/?replicaSet=rs0";
const ACCOUNTS = 25;
const MESSAGES = 1_000;
const REQUESTS = 20;
const MAX_P95_MS = 1_000;

describe(`Message list with ${ACCOUNTS * MESSAGES} messages`, () => {
  let connection: DatabaseConnection;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let headers: Record<string, string>;
  let accountId: string;

  beforeAll(async () => {
    connection = await connectDatabase(mongoUri, "inboxrove_performance_test");
    await connection.db.dropDatabase();
    await migrateDatabase(connection.db);
    const { ownerId } = await provisionLocalOwner(connection, await hashPassword(PASSWORD));
    const start = Date.now();
    for (let a = 0; a < ACCOUNTS; a += 1) {
      const account = testAccount(ownerId, { sync_sequence: decodeInt64("9") });
      accountId = account.id;
      const messages = Array.from({ length: MESSAGES }, (_, index) =>
        testMessage(account, {
          received_at: new Date(start - (index * ACCOUNTS + a) * 100_000),
          from: `Sender ${index % 50} <sender${index % 50}@example.test>`,
          subject: `Weekly report ${index} about project ${index % 20}`,
          snippet: "A short text from the message. ".repeat(6),
          unread: index % 100 === 99,
        }),
      );
      await addMail(connection, account, messages);
    }
    app = await buildApp(testOptions(connection));
    headers = await signIn(app);
  }, 120_000);
  afterAll(async () => {
    await app.close();
    await connection.db.dropDatabase();
    await connection.close();
  });

  it.each([
    ["the first page", {}],
    ["one account", { accountId: "last" }],
    ["unread messages", { unread: "true" }],
    ["a search for a word that all messages have", { q: "report" }],
    ["a search with a filter", { q: "report sender7", unread: "false", accountId: "last" }],
  ])(
    `answers in less than ${MAX_P95_MS} ms (p95): %s`,
    async (name, filter: Record<string, string>) => {
      const query = { ...filter, limit: "100", ...(filter.accountId && { accountId }) };
      const request = async (cursor?: string) => {
        const start = performance.now();
        const response = await app.inject({
          url: "/api/messages",
          headers,
          query: { ...query, ...(cursor && { cursor }) },
        });
        const time = performance.now() - start;
        expect(response.statusCode).toBe(200);
        const page = response.json<{ messages: unknown[]; nextCursor: string | null }>();
        expect(page.messages.length).toBeGreaterThan(0);
        return { time, cursor: page.nextCursor ?? undefined };
      };
      // The first request fills the caches of MongoDB. The target is for the next ones.
      let { cursor } = await request();
      const times: number[] = [];
      for (let i = 0; i < REQUESTS; i += 1) {
        const result = await request(cursor);
        times.push(result.time);
        cursor = result.cursor;
      }
      const p95 = times.sort((a, b) => a - b)[Math.ceil(REQUESTS * 0.95) - 1] ?? Infinity;
      process.stdout.write(`${name}: p95 ${Math.round(p95)} ms\n`);
      expect(p95).toBeLessThan(MAX_P95_MS);
    },
    60_000,
  );
});

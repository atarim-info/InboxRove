import { randomUUID } from "node:crypto";
import process from "node:process";
import {
  COLLECTIONS,
  connectDatabase,
  decodeInt64,
  migrateDatabase,
  provisionLocalOwner,
  type DatabaseConnection,
  type MailAccountDoc,
  type MailMessageDoc,
} from "@inboxrove/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp, hashPassword } from "../../src/index.js";
import { createPublicationToken } from "../../src/publication-token.js";
import { PASSWORD, addMail, signIn, testAccount, testMessage, testOptions } from "./test-app.js";

const mongoUri = process.env.MONGO_URI ?? "mongodb://127.0.0.1:27017/?replicaSet=rs0";

describe("Acknowledgement", () => {
  let connection: DatabaseConnection;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let headers: Record<string, string>;
  let ownerId: string;
  let account: MailAccountDoc;

  const accounts = () => connection.db.collection<MailAccountDoc>(COLLECTIONS.mailAccount);
  /** Adds one new message with the next account sequence, as the worker does. */
  const publish = async (sequence: number) => {
    const first_seen_sequence = decodeInt64(String(sequence));
    await connection.db
      .collection<MailMessageDoc>(COLLECTIONS.mailMessage)
      .insertOne(testMessage(account, { first_seen_sequence }));
    await accounts().updateOne(
      { id: account.id },
      { $set: { sync_sequence: first_seen_sequence } },
    );
  };
  const read = async (query: Record<string, string> = {}) => {
    const response = await app.inject({ url: "/api/messages", headers, query });
    const [entry] = response.json<{
      accounts: { newCount: number; publicationToken: string }[];
    }>().accounts;
    if (!entry) throw new Error("The account is missing");
    return entry;
  };
  const acknowledge = (publicationToken: string, id = account.id) =>
    app.inject({
      method: "POST",
      url: `/api/accounts/${id}/acknowledgements`,
      headers,
      payload: { publicationToken },
    });

  beforeAll(async () => {
    connection = await connectDatabase(mongoUri, "inboxrove_acknowledge_test");
    await connection.db.dropDatabase();
    await migrateDatabase(connection.db);
    ({ ownerId } = await provisionLocalOwner(connection, await hashPassword(PASSWORD)));
    app = await buildApp(testOptions(connection));
    headers = await signIn(app);
  });
  beforeEach(async () => {
    await accounts().deleteMany({});
    await connection.db.collection(COLLECTIONS.mailMessage).deleteMany({});
    account = testAccount(ownerId);
    await addMail(connection, account, [testMessage(account)]);
  });
  afterAll(async () => {
    await app.close();
    await connection.db.dropDatabase();
    await connection.close();
  });

  it("covers all new mail of the account, not only the filtered page", async () => {
    await publish(2);
    await publish(3);
    const seen = await read({ limit: "1", q: "nothing" });
    expect(seen.newCount).toBe(3);
    const response = await acknowledge(seen.publicationToken);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ accountId: account.id, newCount: 0 });
    expect((await read()).newCount).toBe(0);
  });

  it("does not cover mail that arrived after the client loaded the list", async () => {
    const seen = await read();
    await publish(2);
    expect((await acknowledge(seen.publicationToken)).json()).toMatchObject({ newCount: 1 });
  });

  it("changes nothing for an old token after a newer acknowledgement", async () => {
    const old = await read();
    await publish(2);
    await acknowledge((await read()).publicationToken);
    await publish(3);
    const response = await acknowledge(old.publicationToken);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ newCount: 1 });
  });

  it("ends at the highest sequence when many acknowledgements come together", async () => {
    const tokens: string[] = [];
    for (let sequence = 2; sequence <= 11; sequence += 1) {
      await publish(sequence);
      tokens.push((await read()).publicationToken);
    }
    await publish(12);
    const mixed = tokens.map((_, index) => tokens[(index * 7) % tokens.length] ?? "");
    const responses = await Promise.all(mixed.map((token) => acknowledge(token)));
    expect(responses.map(({ statusCode }) => statusCode)).toEqual(tokens.map(() => 200));
    expect((await read()).newCount).toBe(1);
  });

  it("refuses a token from another generation or from a later state", async () => {
    const { publicationToken } = await read();
    const later = createPublicationToken("a".repeat(32), {
      ...account,
      sync_sequence: decodeInt64("9"),
    });
    expect((await acknowledge(later)).statusCode).toBe(409);
    await accounts().updateOne({ id: account.id }, { $inc: { generation: 1 } });
    const response = await acknowledge(publicationToken);
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ code: "stale_generation" });
    expect((await read()).newCount).toBe(1);
  });

  it("refuses a forged token and the token of another account", async () => {
    const other = testAccount(ownerId);
    const secret = "a".repeat(32);
    for (const token of [
      "forged",
      createPublicationToken("b".repeat(32), account),
      createPublicationToken(secret, other),
      createPublicationToken(secret, { ...account, owner_id: randomUUID() }),
    ]) {
      const response = await acknowledge(token);
      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ code: "invalid_request" });
    }
    expect((await read()).newCount).toBe(1);
  });
});

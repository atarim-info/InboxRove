import { randomBytes } from "node:crypto";
import process from "node:process";
import { createLogger } from "@inboxrove/core";
import {
  connectDatabase,
  migrateDatabase,
  provisionLocalOwner,
  type DatabaseConnection,
} from "@inboxrove/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp, hashPassword } from "../../../api/src/index.js";
import {
  PASSWORD,
  TestPhone,
  addMail,
  signIn,
  testAccount,
  testMessage,
  testOptions,
} from "../../../api/test/integration/test-app.js";
import { buildBff } from "../../src/index.js";

const mongoUri = process.env.MONGO_URI ?? "mongodb://127.0.0.1:27017/?replicaSet=rs0";

describe("Phone, BFF and API together", () => {
  let connection: DatabaseConnection;
  let api: Awaited<ReturnType<typeof buildApp>>;
  let bff: Awaited<ReturnType<typeof buildBff>>;
  let messageId: string;

  beforeAll(async () => {
    connection = await connectDatabase(mongoUri, `inboxrove_bff_${randomBytes(4).toString("hex")}`);
    await migrateDatabase(connection.db);
    const { ownerId } = await provisionLocalOwner(connection, await hashPassword(PASSWORD));
    const account = testAccount(ownerId);
    const message = testMessage(account, { subject: "Two words" });
    messageId = message.id;
    await addMail(connection, account, [message]);
    api = await buildApp(testOptions(connection));
    bff = await buildBff({
      apiUrl: await api.listen({ host: "127.0.0.1", port: 0 }),
      trustedProxies: [],
      logger: createLogger({ destination: { write: () => undefined } }),
    });
  });
  afterAll(async () => {
    await bff.close();
    await api.close();
    await connection.db.dropDatabase();
    await connection.close();
  });

  it("connects a phone, reads, sets a star and signs out", async () => {
    const browser = await signIn(api);
    const made = await api.inject({
      method: "POST",
      url: "/api/auth/pairing-codes",
      headers: browser,
    });
    const phone = new TestPhone(() => bff);
    const connected = await bff.inject({
      method: "POST",
      url: "/api/auth/devices",
      payload: { code: made.json<{ code: string }>().code, name: "P", publicKey: phone.publicKey },
    });
    expect(connected.statusCode, connected.body).toBe(201);
    phone.id = connected.json<{ id: string }>().id;

    const found = await phone.send("GET", "/api/messages?q=two%20words&limit=5");
    expect(found.statusCode, found.body).toBe(200);
    expect(found.json<{ messages: { id: string }[] }>().messages.map(({ id }) => id)).toEqual([
      messageId,
    ]);
    const star = await phone.send("PATCH", `/api/messages/${messageId}`, '{"isImportant":true}');
    expect(star.statusCode, star.body).toBe(200);
    expect(star.json()).toMatchObject({ isImportant: true });
    expect((await phone.send("POST", "/api/auth/logout")).statusCode).toBe(204);
    expect((await phone.send("GET", "/api/accounts")).statusCode).toBe(401);
  });
});

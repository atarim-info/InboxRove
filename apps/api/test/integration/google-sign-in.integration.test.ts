import { randomBytes } from "node:crypto";
import process from "node:process";
import type { Account } from "@inboxrove/api-types";
import { createLogger } from "@inboxrove/core";
import {
  COLLECTIONS,
  connectDatabase,
  findAccount,
  findCredential,
  migrateDatabase,
  provisionLocalOwner,
  type DatabaseConnection,
} from "@inboxrove/db";
import { decryptSecret } from "@inboxrove/vault";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { FakeGoogle } from "../../../../packages/test-kit/src/index.js";
import { buildApp, hashPassword } from "../../src/index.js";
import { GMAIL_REDIRECT, PASSWORD, signIn, testOptions } from "./test-app.js";

const mongoUri = process.env.MONGO_URI ?? "mongodb://127.0.0.1:27017/?replicaSet=rs0";
const KEYS = new Map([[1, randomBytes(32)]]);
const CALLBACK = "/api/accounts/oauth/gmail/callback";

describe("Google sign-in", () => {
  let connection: DatabaseConnection;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let headers: Record<string, string>;
  let ownerId: string;
  let google: FakeGoogle;
  let time: Date;
  const logs: string[] = [];

  const build = (overrides = {}) =>
    buildApp(
      testOptions(connection, {
        readKeys: () => KEYS,
        now: () => time,
        logger: createLogger({ destination: { write: (line: string) => void logs.push(line) } }),
        ...overrides,
      }),
    );
  const add = async (): Promise<Account> => {
    const payload = { connectorKind: "gmail", label: "My Gmail" };
    const response = await app.inject({ method: "POST", url: "/api/accounts", headers, payload });
    expect(response.statusCode, response.body).toBe(201);
    return response.json<Account>();
  };
  const authorize = (id: string) =>
    app.inject({ method: "POST", url: `/api/accounts/${id}/authorize`, headers });
  const approve = async (id: string) =>
    google.approve((await authorize(id)).json<{ authorizationUrl: string }>().authorizationUrl);
  /** The browser sends only the cookie. */
  const callback = async (query: Record<string, string>, cookie = headers.cookie ?? "") => {
    const response = await app.inject({ url: CALLBACK, query, headers: { cookie } });
    return { status: response.statusCode, location: response.headers.location };
  };
  const FAILED = { status: 302, location: "/accounts?signin=failed" };

  beforeAll(async () => {
    connection = await connectDatabase(mongoUri, "inboxrove_google_test");
    await connection.db.dropDatabase();
    await migrateDatabase(connection.db);
    ({ ownerId } = await provisionLocalOwner(connection, await hashPassword(PASSWORD)));
    time = new Date();
    app = await build();
    headers = await signIn(app);
  });
  beforeEach(async () => {
    google = new FakeGoogle();
    time = new Date();
    await connection.db.collection(COLLECTIONS.mailAccount).deleteMany({});
    await connection.db.collection(COLLECTIONS.mailCredential).deleteMany({});
  });
  afterAll(async () => {
    await app.close();
    await connection.db.dropDatabase();
    await connection.close();
  });

  it("waits for the sign-in, and then starts the account with the encrypted code", async () => {
    const { id, ...account } = await add();
    expect(account).toMatchObject({
      connectorKind: "gmail",
      lifecycleState: "reauthorization_required",
      health: { code: null },
      nextDueAt: null,
    });
    const { code, state } = await approve(id);
    expect(await callback({ code, state })).toEqual({ status: 302, location: "/accounts" });
    expect(await findAccount(connection.db, ownerId, id)).toMatchObject({
      lifecycle_state: "active",
      next_due_at: time,
    });
    const credential = await findCredential(connection.db, ownerId, id);
    if (!credential) throw new Error("The code is missing");
    const secret = decryptSecret(KEYS, credential, { ownerId, accountId: id });
    expect(JSON.parse(secret)).toMatchObject({ code, redirectUri: GMAIL_REDIRECT });
    const text = logs.join("\n");
    expect(text).toContain("Google sign-in stored");
    for (const hidden of [code, state]) expect(text).not.toContain(hidden);
  });

  it("accepts a state only one time, and only for ten minutes", async () => {
    const { id } = await add();
    const first = await approve(id);
    const late = await approve(id);
    expect((await callback(first)).location).toBe("/accounts");
    expect(await callback(first)).toEqual(FAILED);
    // The first sign-in made the generation of this state old.
    expect(await callback(late)).toEqual(FAILED);
    const expired = await approve(id);
    time = new Date(time.getTime() + 11 * 60_000);
    expect(await callback(expired)).toEqual(FAILED);
  });

  it("refuses a changed state, a missing code and a refusal of the owner", async () => {
    const { id } = await add();
    const { code, state } = await approve(id);
    expect(await callback({ code, state: `x${state}` })).toEqual(FAILED);
    expect(await callback({ code })).toEqual(FAILED);
    expect(await callback({ state })).toEqual(FAILED);
    expect(await callback({ state, error: "access_denied" })).toEqual(FAILED);
    expect(await findCredential(connection.db, ownerId, id)).toBeNull();
  });

  it("needs the session of the owner", async () => {
    const { id } = await add();
    expect((await callback(await approve(id), "")).status).toBe(401);
    expect(await findCredential(connection.db, ownerId, id)).toBeNull();
  });

  it("does not start a Google sign-in for an IMAP account", async () => {
    const { id } = await add();
    await connection.db
      .collection(COLLECTIONS.mailAccount)
      .updateOne({ id }, { $set: { connector_kind: "imap" } });
    expect((await authorize(id)).statusCode).toBe(404);
  });

  it("tells that InboxRove is not registered at Google", async () => {
    const { id } = await add();
    const other = await build({ gmail: undefined });
    try {
      for (const [url, payload] of [
        ["/api/accounts", { connectorKind: "gmail", label: "x" }],
        [`/api/accounts/${id}/authorize`, undefined],
      ] as const) {
        const request = { method: "POST", url, headers, ...(payload && { payload }) } as const;
        const response = await other.inject(request);
        expect(response.statusCode).toBe(400);
        expect(response.json()).toMatchObject({ code: "google_not_configured" });
      }
    } finally {
      await other.close();
    }
  });
});

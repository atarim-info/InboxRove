import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { randomBytes, randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import type { Account } from "@inboxrove/api-types";
import { createLogger } from "@inboxrove/core";
import {
  COLLECTIONS,
  claimDueAccount,
  connectDatabase,
  findAccount,
  findCredential,
  migrateDatabase,
  provisionLocalOwner,
  recordSyncFailure,
  type DatabaseConnection,
} from "@inboxrove/db";
import { decryptSecret } from "@inboxrove/vault";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp, hashPassword } from "../../src/index.js";
import { ALLOWED_HOST, PASSWORD, signIn, testOptions } from "./test-app.js";

const mongoUri = process.env.MONGO_URI ?? "mongodb://127.0.0.1:27017/?replicaSet=rs0";
const SECRET = "fake-app-password-7391";
const USERNAME = "private-user@example.test";
const SETUP = {
  connectorKind: "imap",
  label: "Personal mail",
  host: ALLOWED_HOST,
  port: 993,
  username: USERNAME,
  password: SECRET,
};

describe("Account routes", () => {
  const keys = new Map([[1, randomBytes(32)]]);
  const directory = mkdtempSync(join(tmpdir(), "inboxrove-accounts-"));
  const ledgerPath = join(directory, "ledger.json");
  const outputs: string[] = [];
  const logs: string[] = [];
  let connection: DatabaseConnection;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let headers: Record<string, string>;
  let ownerId: string;

  const call = async (
    method: "GET" | "POST" | "PATCH" | "DELETE",
    url: string,
    payload?: object,
  ) => {
    const response = await app.inject({ method, url, headers, ...(payload && { payload }) });
    outputs.push(response.body, JSON.stringify(response.headers));
    return response;
  };
  const add = async (fields: object = {}): Promise<Account> => {
    const response = await call("POST", "/api/accounts", { ...SETUP, ...fields });
    expect(response.statusCode, response.body).toBe(201);
    return response.json<Account>();
  };
  const list = async () =>
    (await call("GET", "/api/accounts")).json<{ accounts: Account[] }>().accounts;

  beforeAll(async () => {
    connection = await connectDatabase(mongoUri, "inboxrove_accounts_test");
    await connection.db.dropDatabase();
    await migrateDatabase(connection.db);
    ({ ownerId } = await provisionLocalOwner(connection, await hashPassword(PASSWORD)));
    app = await buildApp(
      testOptions(connection, {
        readKeys: () => keys,
        deletionLedgerPath: ledgerPath,
        logger: createLogger({
          level: "debug",
          destination: { write: (line: string) => logs.push(line) },
        }),
      }),
    );
    headers = await signIn(app);
  });
  beforeEach(async () => {
    await connection.db.collection(COLLECTIONS.mailAccount).deleteMany({});
    await connection.db.collection(COLLECTIONS.mailCredential).deleteMany({});
  });
  afterAll(async () => {
    await app.close();
    await connection.db.dropDatabase();
    await connection.close();
    rmSync(directory, { recursive: true, force: true });
  });

  it("adds an account that is due at once, with an encrypted password", async () => {
    const account = await add();
    expect(account).toMatchObject({
      label: "Personal mail",
      connectorKind: "imap",
      lifecycleState: "active",
      generation: 1,
      health: { status: "syncing", code: null, isStale: false },
      lastSuccessAt: null,
      username: USERNAME,
    });
    const credential = await findCredential(connection.db, ownerId, account.id);
    if (!credential) throw new Error("The password is missing");
    expect(decryptSecret(keys, credential, { ownerId, accountId: account.id })).toBe(SECRET);
    expect(await claimDueAccount(connection.db, new Date())).toMatchObject({
      accountId: account.id,
    });
    expect(await list()).toEqual([account]);
  });

  it("lists the accounts in the order in which the owner added them", async () => {
    for (const label of ["b", "a", "c"]) {
      await add({ label });
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    expect((await list()).map(({ label }) => label)).toEqual(["b", "a", "c"]);
  });

  it.each([
    ["another mail server", { host: "mail.other.test" }],
    ["this computer", { host: "127.0.0.1" }],
    ["a cloud metadata address", { host: "169.254.169.254" }],
  ])("refuses %s", async (_name, fields) => {
    const response = await call("POST", "/api/accounts", { ...SETUP, ...fields });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ code: "host_not_allowed" });
    expect(await list()).toEqual([]);
  });

  it.each([
    ["no password", { password: undefined }],
    ["an empty label", { label: "  " }],
    ["a wrong port", { port: 70_000 }],
    ["a line break in the user name", { username: "a\r\nb" }],
    ["a line break in the password", { password: "a\r\nb" }],
    ["an unknown connector", { connectorKind: "pop3" }],
  ])("refuses %s", async (_name, fields) => {
    const response = await call("POST", "/api/accounts", { ...SETUP, ...fields });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ code: "invalid_request" });
  });

  it("changes the label without a new generation, and pauses and resumes", async () => {
    const { id } = await add();
    const url = `/api/accounts/${id}`;
    const renamed = await call("PATCH", url, { generation: 1, label: " Work " });
    expect(renamed.json()).toMatchObject({ label: "Work", generation: 1 });

    const paused = await call("PATCH", url, { generation: 1, label: "Old", paused: true });
    expect(paused.json()).toMatchObject({
      label: "Old",
      generation: 2,
      lifecycleState: "paused",
      nextDueAt: null,
    });
    const same = await call("PATCH", url, { generation: 2, paused: true });
    expect(same.json()).toEqual(paused.json());
    const resumed = await call("PATCH", url, { generation: 2, paused: false });
    expect(resumed.json()).toMatchObject({ lifecycleState: "active", generation: 3 });
  });

  it("refuses an old generation and a request without a change", async () => {
    const { id } = await add();
    const url = `/api/accounts/${id}`;
    await call("PATCH", url, { generation: 1, paused: true });
    for (const change of [{ paused: false }, { paused: true }, { label: "New" }]) {
      const response = await call("PATCH", url, { generation: 1, ...change });
      expect(response.statusCode).toBe(409);
      expect(response.json()).toMatchObject({ code: "stale_generation" });
    }
    expect((await list())[0]).toMatchObject({ label: "Personal mail", generation: 2 });
    expect((await call("PATCH", url, { generation: 2 })).statusCode).toBe(400);
  });

  it("shows why an account failed", async () => {
    await add();
    const lease = await claimDueAccount(connection.db, new Date());
    if (!lease) throw new Error("No account was due");
    await recordSyncFailure(connection.db, lease, "auth_failed", new Date());
    expect((await list())[0]).toMatchObject({
      lifecycleState: "reauthorization_required",
      health: { status: "failed", code: "auth_failed", isStale: true },
      nextDueAt: null,
    });
  });

  describe("a new password", () => {
    const NEW_SECRET = "fake-app-password-8462";
    const refuseSignIn = async () => {
      const lease = await claimDueAccount(connection.db, new Date());
      if (!lease) throw new Error("No account was due");
      await recordSyncFailure(connection.db, lease, "auth_failed", new Date());
    };
    const storedPassword = async (accountId: string) => {
      const credential = await findCredential(connection.db, ownerId, accountId);
      if (!credential) throw new Error("The password is missing");
      return decryptSecret(keys, credential, { ownerId, accountId });
    };
    const reconnect = (id: string, body: object) =>
      call("POST", `/api/accounts/${id}/reconnect`, { password: NEW_SECRET, ...body });
    const change = (id: string, fields: object) =>
      connection.db.collection(COLLECTIONS.mailAccount).updateOne({ id }, { $set: fields });

    it("starts an account again after a refused sign-in", async () => {
      const { id } = await add();
      await refuseSignIn();
      const response = await reconnect(id, { generation: 1, username: "full@example.test" });
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json()).toMatchObject({
        id,
        lifecycleState: "active",
        generation: 2,
        health: { status: "syncing", code: null },
      });
      expect(await storedPassword(id)).toBe(NEW_SECRET);
      expect(await claimDueAccount(connection.db, new Date())).toMatchObject({ accountId: id });
      expect(await findAccount(connection.db, ownerId, id)).toMatchObject({
        imap_config: { host: ALLOWED_HOST, port: 993, username: "full@example.test" },
        failure_count: 0,
      });
    });

    it("changes only the user name of an account without mail, and keeps the password", async () => {
      const { id } = await add();
      await refuseSignIn();
      const response = await reconnect(id, {
        generation: 1,
        username: "full@example.test",
        password: undefined,
      });
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json()).toMatchObject({
        lifecycleState: "active",
        generation: 2,
        username: "full@example.test",
      });
      expect(await storedPassword(id)).toBe(SECRET);
      expect(await claimDueAccount(connection.db, new Date())).toMatchObject({ accountId: id });
    });

    it("changes the name in the list only if it was the old user name", async () => {
      const same = await add({ label: USERNAME });
      const other = await add();
      const username = "full@example.test";
      for (const [id, label] of [
        [same.id, username],
        [other.id, "Personal mail"],
      ] as const) {
        expect((await reconnect(id, { generation: 1, username })).json()).toMatchObject({ label });
      }
    });

    it("keeps the user name when the request has none", async () => {
      const { id } = await add();
      expect((await reconnect(id, { generation: 1 })).statusCode).toBe(200);
      expect(await findAccount(connection.db, ownerId, id)).toMatchObject({
        imap_config: { username: USERNAME },
      });
    });

    it("refuses another user name when the account already has mail", async () => {
      const { id } = await add();
      await change(id, { last_success_at: new Date() });
      const other = await reconnect(id, { generation: 1, username: "other@example.test" });
      expect(other.statusCode).toBe(400);
      expect(other.json()).toMatchObject({ code: "invalid_request" });
      const nameOnly = { generation: 1, username: "other@example.test", password: undefined };
      expect((await reconnect(id, nameOnly)).statusCode).toBe(400);
      expect(await storedPassword(id)).toBe(SECRET);
      const same = await reconnect(id, { generation: 1, username: USERNAME });
      expect(same.statusCode).toBe(200);
    });

    it("respects the time that the provider asked to wait", async () => {
      const { id } = await add();
      const later = new Date(Date.now() + 600_000);
      await change(id, { health_code: "rate_limited", next_due_at: later });
      expect((await reconnect(id, { generation: 1 })).json()).toMatchObject({
        health: { code: "rate_limited" },
        nextDueAt: later.toISOString(),
      });
    });

    it("refuses an old generation, an unknown account and a request without a change", async () => {
      const { id } = await add();
      const old = await reconnect(id, { generation: 2 });
      expect(old.statusCode).toBe(409);
      expect((await reconnect(randomUUID(), { generation: 1 })).statusCode).toBe(404);
      expect((await reconnect(id, { generation: 1, password: undefined })).statusCode).toBe(400);
      expect((await reconnect(id, { generation: 1, password: "a\r\nb" })).statusCode).toBe(400);
      await change(id, { lifecycle_state: "deleting" });
      expect((await reconnect(id, { generation: 1 })).statusCode).toBe(404);
      expect(await storedPassword(id)).toBe(SECRET);
    });
  });

  it("deletes an account completely, and accepts the same request again", async () => {
    const { id } = await add();
    const other = await add({ label: "Other" });
    const url = `/api/accounts/${id}`;
    expect((await call("DELETE", url)).statusCode).toBe(204);
    expect(await findCredential(connection.db, ownerId, id)).toBeNull();
    expect(await list()).toEqual([other]);
    expect(readFileSync(ledgerPath, "utf8")).toContain(id);
    expect((await call("DELETE", url)).statusCode).toBe(204);
    expect((await call("DELETE", `/api/accounts/${randomUUID()}`)).statusCode).toBe(404);
    expect((await call("DELETE", "/api/accounts/x")).statusCode).toBe(400);
  });

  // This test comes last: it checks the responses and the log of all tests above.
  it("never shows the password in a response, or the sign-in in the log", async () => {
    await add();
    await list();
    expect(outputs.length).toBeGreaterThan(20);
    const log = logs.join("\n");
    const text = [...outputs, log].join("\n");
    expect(log).toContain("Account added");
    expect(text).not.toContain(SECRET);
    expect(text).not.toContain("fake-app-password-8462");
    expect(log).not.toContain(USERNAME);
    expect(log).not.toContain("full@example.test");
  });
});

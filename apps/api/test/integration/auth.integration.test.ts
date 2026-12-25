import { spawnSync } from "node:child_process";
import process from "node:process";
import {
  COLLECTIONS,
  connectDatabase,
  migrateDatabase,
  provisionLocalOwner,
  type DatabaseConnection,
} from "@inboxrove/db";
import { createLogger } from "@inboxrove/core";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp, hashPassword, SESSION_COOKIE } from "../../src/index.js";

const mongoUri = process.env.MONGO_URI ?? "mongodb://127.0.0.1:27017/?replicaSet=rs0";
const testDbName = "inboxrove_auth_integration_test";
const PASSWORD = "fixture-password-1";
const NEW_PASSWORD = "fixture-password-2";
const PUBLIC_ROUTES = ["GET /healthz", "POST /api/auth/login"];

describe("Built-in owner login", () => {
  let connection: DatabaseConnection;
  let passwordHash: string;
  let ownerId: string;
  let now: Date;
  let logs: string[];
  let app: Awaited<ReturnType<typeof buildApp>>;

  beforeAll(async () => {
    connection = await connectDatabase(mongoUri, testDbName);
    await connection.db.dropDatabase();
    await migrateDatabase(connection.db);
    passwordHash = await hashPassword(PASSWORD);
  });

  beforeEach(async () => {
    await connection.db.collection(COLLECTIONS.ownerSession).deleteMany({});
    ({ ownerId } = await provisionLocalOwner(connection, passwordHash));
    now = new Date();
    logs = [];
    app = await buildApp({
      db: connection.db,
      sessionSecret: "s".repeat(32),
      logger: createLogger({ destination: { write: (line: string) => void logs.push(line) } }),
      now: () => now,
    });
  });

  afterAll(async () => {
    await connection.db.dropDatabase();
    await connection.close();
  });

  const login = (password: string) =>
    app.inject({ method: "POST", url: "/api/auth/login", payload: { password } });
  const getSession = (cookie?: string) =>
    app.inject({
      method: "GET",
      url: "/api/auth/session",
      ...(cookie ? { cookies: { [SESSION_COOKIE]: cookie } } : {}),
    });
  const loginCookie = async () => {
    const res = await login(PASSWORD);
    expect(res.statusCode, res.body).toBe(200);
    return res.cookies.find((c) => c.name === SESSION_COOKIE)?.value as string;
  };

  it("issues a protected session cookie and resolves the owner", async () => {
    const res = await login(PASSWORD);
    expect(res.statusCode).toBe(200);
    expect(res.headers["cache-control"]).toBe("no-store");
    const cookie = res.cookies.find((c) => c.name === SESSION_COOKIE);
    expect(cookie).toMatchObject({ httpOnly: true, secure: true, sameSite: "Lax", path: "/" });

    const session = await getSession(cookie?.value);
    expect(session.statusCode).toBe(200);
    expect(session.json()).toEqual({ ownerId, expiresAt: res.json().expiresAt });
  });

  it("stores neither the password nor the cookie value in the database or logs", async () => {
    const cookie = await loginCookie();
    await login("wrong-password-here");
    const stored = JSON.stringify([
      await connection.db.collection(COLLECTIONS.owner).find().toArray(),
      await connection.db.collection(COLLECTIONS.ownerSession).find().toArray(),
      logs,
    ]);
    expect(logs.length).toBeGreaterThan(0);
    for (const secret of [cookie, PASSWORD, "wrong-password-here"]) {
      expect(stored).not.toContain(secret);
    }
  });

  it("returns 401 for a wrong password and sets no cookie", async () => {
    const res = await login("wrong-password-here");
    expect(res.statusCode).toBe(401);
    expect(res.cookies).toEqual([]);
    expect(res.json()).toMatchObject({ code: "invalid_credentials", retryable: false });
    expect(res.json().requestId).toEqual(expect.any(String));
  });

  it("returns 401 for a login when no owner exists", async () => {
    await connection.db.collection(COLLECTIONS.owner).deleteMany({});
    expect((await login(PASSWORD)).statusCode).toBe(401);
  });

  it("returns 401 for a missing cookie and for an unknown cookie", async () => {
    expect((await getSession()).statusCode).toBe(401);
    expect((await getSession("a".repeat(43))).statusCode).toBe(401);
  });

  it("returns 401 after the session expires", async () => {
    const cookie = await loginCookie();
    const { expires_at: expiresAt } = (await connection.db
      .collection(COLLECTIONS.ownerSession)
      .findOne({})) as unknown as { expires_at: Date };

    now = new Date(expiresAt.getTime() - 1);
    expect((await getSession(cookie)).statusCode).toBe(200);
    now = expiresAt;
    expect((await getSession(cookie)).statusCode).toBe(401);
  });

  it("ends only the current session at logout", async () => {
    const [first, second] = [await loginCookie(), await loginCookie()];
    const res = await app.inject({
      method: "POST",
      url: "/api/auth/logout",
      cookies: { [SESSION_COOKIE]: first },
    });
    expect(res.statusCode).toBe(204);
    expect(res.cookies.find((c) => c.name === SESSION_COOKIE)?.value).toBe("");
    expect((await getSession(first)).statusCode).toBe(401);
    expect((await getSession(second)).statusCode).toBe(200);
  });

  it("rejects a cookie that was made with a different session secret", async () => {
    const cookie = await loginCookie();
    app = await buildApp({
      db: connection.db,
      sessionSecret: "t".repeat(32),
      logger: createLogger({ destination: { write: () => undefined } }),
    });
    expect((await getSession(cookie)).statusCode).toBe(401);
  });

  it("limits repeated login attempts", async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 11; i += 1) {
      // An invalid body also counts, and it does not need a slow password check.
      const res = await app.inject({ method: "POST", url: "/api/auth/login", payload: {} });
      statuses.push(res.statusCode);
    }
    expect(statuses.slice(0, 10)).toEqual(Array<number>(10).fill(400));
    expect(statuses[10]).toBe(429);
    const blocked = await login(PASSWORD);
    expect(blocked.statusCode).toBe(429);
    expect(blocked.json()).toMatchObject({ code: "rate_limited", retryable: true });
  });

  it("requires a session on every route except the public routes", async () => {
    const names = app.registeredRoutes.map((r) => `${r.method} ${r.url}`);
    expect(names).toEqual(expect.arrayContaining([...PUBLIC_ROUTES, "POST /api/auth/logout"]));

    for (const { method, url } of app.registeredRoutes) {
      const res = await app.inject({ method: method as "GET", url });
      const isPublic = PUBLIC_ROUTES.includes(`${method} ${url}`);
      expect(res.json().code === "unauthenticated", `${method} ${url}`).toBe(!isPublic);
      expect(res.statusCode === 401, `${method} ${url}`).toBe(!isPublic);
    }
    // An unknown route does not tell a visitor that it does not exist.
    expect((await app.inject({ method: "GET", url: "/api/unknown" })).statusCode).toBe(401);
  });

  it("hides internal error details", async () => {
    app = await buildApp({
      db: {
        collection: () => {
          throw new Error("secret-internal-detail");
        },
      } as never,
      sessionSecret: "s".repeat(32),
      logger: createLogger({ destination: { write: () => undefined } }),
    });
    const res = await login(PASSWORD);
    expect(res.statusCode).toBe(500);
    expect(res.json()).toMatchObject({ code: "internal_error", retryable: false });
    expect(res.body).not.toContain("secret-internal-detail");
  });

  it("changes the password with owner:provision and ends all sessions", async () => {
    const cookie = await loginCookie();
    const res = spawnSync("pnpm", ["--silent", "owner:provision"], {
      env: { ...process.env, MONGO_URI: mongoUri, MONGO_DB_NAME: testDbName },
      input: `${NEW_PASSWORD}\n`,
      encoding: "utf8",
      shell: process.platform === "win32",
    });
    const output = `${res.stdout}${res.stderr}`;
    expect(res.status, output).toBe(0);
    expect(output).not.toContain(NEW_PASSWORD);

    expect((await getSession(cookie)).statusCode).toBe(401);
    expect((await login(PASSWORD)).statusCode).toBe(401);
    const newLogin = await login(NEW_PASSWORD);
    expect(newLogin.statusCode).toBe(200);
    expect(await connection.db.collection(COLLECTIONS.owner).countDocuments()).toBe(1);
    const session = await getSession(newLogin.cookies[0]?.value);
    expect(session.json().ownerId).toBe(ownerId);
  }, 60_000);
});

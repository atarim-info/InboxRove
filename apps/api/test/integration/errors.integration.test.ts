import { connect, createServer, type AddressInfo, type Socket } from "node:net";
import process from "node:process";
import { createLogger } from "@inboxrove/core";
import { connectDatabase, migrateDatabase, type DatabaseConnection } from "@inboxrove/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { API_ERRORS, ApiError, buildApp, type ErrorCode } from "../../src/index.js";
import { ORIGIN, TestPhone, testOptions } from "./test-app.js";

const mongoUri = process.env.MONGO_URI ?? "mongodb://127.0.0.1:27017/?replicaSet=rs0";
const testDbName = "inboxrove_errors_integration_test";
const PROVIDER_TEXT = "imap.provider.test said AUTHENTICATIONFAILED";

function providerError(fields: object = {}): Error {
  return Object.assign(new Error(PROVIDER_TEXT), fields);
}

describe("Error envelope", () => {
  let connection: DatabaseConnection;
  let logs: string[];

  // The test routes are public paths, because the session check comes before each route.
  const appThatThrows = async (
    error: unknown,
    { client, db }: Pick<DatabaseConnection, "client" | "db"> = connection,
  ) => {
    logs = [];
    const logger = createLogger({
      destination: { write: (line: string) => void logs.push(line) },
    });
    const app = await buildApp(testOptions({ client, db }, { logger }));
    app.addHook("preHandler", async () => {
      if (error) {
        throw error;
      }
    });
    return app;
  };
  const expectEnvelope = (
    res: { statusCode: number; body: string; json: () => unknown },
    code: ErrorCode,
  ) => {
    const { status, message, retryable } = API_ERRORS[code];
    expect(res.json()).toEqual({ code, message, retryable, requestId: expect.any(String) });
    expect(res.statusCode).toBe(status);
    expect(res.body).not.toMatch(/provider|AUTHENTICATIONFAILED|Mongo|node_modules|\bat \S+:\d+/);
  };

  beforeAll(async () => {
    connection = await connectDatabase(mongoUri, testDbName);
    await connection.db.dropDatabase();
    await migrateDatabase(connection.db);
  });

  afterAll(async () => {
    await connection.db.dropDatabase();
    await connection.close();
  });

  it("maps the statuses of the design to error codes", () => {
    const statusOf = (code: ErrorCode) => [API_ERRORS[code].status, API_ERRORS[code].retryable];
    expect(statusOf("unauthenticated")).toEqual([401, false]);
    expect(statusOf("not_found")).toEqual([404, false]);
    expect(statusOf("stale_generation")).toEqual([409, false]);
    expect(statusOf("rate_limited")).toEqual([429, true]);
    expect(statusOf("service_unavailable")).toEqual([503, true]);
  });

  it("sends the envelope for every error code that a route throws", async () => {
    for (const code of Object.keys(API_ERRORS) as ErrorCode[]) {
      const app = await appThatThrows(new ApiError(code));
      expectEnvelope(await app.inject("/healthz"), code);
      await app.close();
    }
  });

  it("does not show the text or the status of an error from another library", async () => {
    const errors = [
      providerError(),
      providerError({ statusCode: 401 }),
      providerError({ statusCode: 429 }),
      providerError({ statusCode: 503 }),
      PROVIDER_TEXT,
    ];
    for (const error of errors) {
      const app = await appThatThrows(error);
      expectEnvelope(await app.inject("/healthz"), "internal_error");
      expect(logs.join(""), "the log helps to find the cause").toContain("Request failed");
      await app.close();
    }
  });

  it("sends the envelope for errors of the framework", async () => {
    const app = await appThatThrows(null);
    const login = (payload: string, type = "application/json") =>
      app.inject({
        method: "POST",
        url: "/api/auth/login",
        headers: { origin: ORIGIN, "content-type": type },
        payload,
      });
    expectEnvelope(await login("{ not json"), "invalid_request");
    expectEnvelope(await login("{}"), "invalid_request");
    expectEnvelope(await login("<a/>", "application/xml"), "invalid_request");
    expectEnvelope(await login("x".repeat(2 * 1024 * 1024)), "invalid_request");
    expectEnvelope(await app.inject("/api/%zz"), "invalid_request");
    expectEnvelope(await app.inject("/api/unknown"), "unauthenticated");

    let last = await login("{}");
    for (let i = 0; i < 10 && last.statusCode !== 429; i += 1) {
      last = await login("{}");
    }
    expectEnvelope(last, "rate_limited");
    expect(Number(last.headers["retry-after"])).toBeGreaterThan(0);
    await app.close();
  });

  it("returns 503 on every route that needs the database when it is down", async () => {
    const target = new URL(mongoUri);
    const sockets = new Set<Socket>();
    const proxy = createServer((socket) => {
      const upstream = connect(Number(target.port || 27017), target.hostname);
      for (const s of [socket, upstream]) {
        sockets.add(s);
        s.on("error", () => undefined);
      }
      socket.pipe(upstream).pipe(socket);
    });
    await new Promise<void>((done) => proxy.listen(0, "127.0.0.1", done));
    const port = (proxy.address() as AddressInfo).port;
    const uri = `mongodb://127.0.0.1:${port}/?directConnection=true`;
    const viaProxy = await connectDatabase(uri, testDbName);
    try {
      const app = await appThatThrows(null, viaProxy);
      proxy.close();
      for (const socket of sockets) {
        socket.destroy();
      }
      const routes = app.registeredRoutes.filter(({ url }) => url !== "/healthz");
      expect(routes.length).toBeGreaterThanOrEqual(3);
      // The fields for both public routes that have a body.
      const { publicKey } = new TestPhone(() => app);
      const payload = { password: "fixture-password-1", code: "code", name: "Phone", publicKey };
      const responses = await Promise.all(
        routes.map(({ method, url }) =>
          app.inject({
            method: method as "POST",
            url,
            headers: { origin: ORIGIN, cookie: "inboxrove_session=fixture" },
            ...(method === "POST" ? { payload } : {}),
          }),
        ),
      );
      for (const res of responses) {
        expectEnvelope(res, "service_unavailable");
      }
      await app.close();
    } finally {
      await viaProxy.close();
      proxy.close();
    }
  }, 40_000);
});

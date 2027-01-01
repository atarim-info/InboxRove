import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import {
  CONNECT_DEVICE_ROUTE,
  DEVICE_HEADERS,
  DEVICE_ROUTES,
  createLogger,
  loadBffConfig,
} from "@inboxrove/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { buildBff } from "../src/index.js";

const ID = "8e1b0c9a-4b7e-4c55-8a4e-6f1f5a1d0c01";
const SIGNED = Object.fromEntries(Object.values(DEVICE_HEADERS).map((name) => [name, `v-${name}`]));

describe("BFF of the phone app", () => {
  let api: Server;
  let seen: { method?: string; url?: string; headers: IncomingMessage["headers"]; body: string }[];
  let logs: string[];
  let bff: Awaited<ReturnType<typeof buildBff>>;
  let hangs: boolean;

  beforeEach(async () => {
    seen = [];
    logs = [];
    hangs = false;
    api = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on("data", (chunk: Buffer) => chunks.push(chunk));
      request.on("end", () => {
        const { method, url, headers } = request;
        const body = Buffer.concat(chunks).toString();
        seen.push({ ...(method && { method }), ...(url && { url }), headers, body });
        if (hangs) return;
        if (url?.startsWith("/api/accounts?redirect")) {
          response.writeHead(302, { location: "http://evil.example" }).end();
          return;
        }
        response.setHeader("set-cookie", "secret=1");
        response.setHeader("content-type", "application/json");
        response.end('{"from":"api"}');
      });
    });
    await new Promise<void>((done) => api.listen(0, "127.0.0.1", done));
    bff = await buildBff({
      apiUrl: `http://127.0.0.1:${(api.address() as AddressInfo).port}`,
      trustedProxies: ["127.0.0.0/8"],
      timeoutMs: 300,
      logger: createLogger({ destination: { write: (line: string) => void logs.push(line) } }),
    });
  });
  afterEach(async () => {
    await bff.close();
    api.closeAllConnections();
    await new Promise((done) => api.close(done));
  });

  it("sends each permitted route to the API, with the same address", async () => {
    for (const route of DEVICE_ROUTES) {
      const [method, pattern] = route.split(" ") as ["GET", string];
      const url = `${pattern.replace(":id", ID)}?q=a%20b`;
      const response = await bff.inject({ method, url, headers: SIGNED });
      expect(response.statusCode, route).toBe(200);
      expect(response.json()).toEqual({ from: "api" });
      expect(seen.at(-1), route).toMatchObject({ method, url, headers: SIGNED });
    }
  });

  it("refuses each other address without a request to the API", async () => {
    const refused = [
      ["POST", "/api/auth/login"],
      ["POST", "/api/auth/pairing-codes"],
      ["GET", "/api/auth/devices"],
      ["DELETE", `/api/auth/devices/${ID}`],
      ["POST", "/api/accounts"],
      ["PATCH", `/api/accounts/${ID}`],
      ["DELETE", `/api/accounts/${ID}`],
      ["POST", `/api/accounts/${ID}/reconnect`],
      ["GET", "/metrics"],
      ["GET", "/readyz"],
      ["GET", "/"],
    ] as const;
    for (const [method, url] of refused) {
      const response = await bff.inject({ method, url, headers: SIGNED });
      expect(response.statusCode, `${method} ${url}`).toBe(404);
      expect(response.json()).toMatchObject({ code: "not_found" });
    }
    for (const id of ["..", "%2e%2e", "..%2faccounts", "x"]) {
      const response = await bff.inject({ url: `/api/messages/${id}`, headers: SIGNED });
      expect([400, 404], id).toContain(response.statusCode);
    }
    expect(seen).toEqual([]);
  });

  it("refuses a request that has no signature", async () => {
    for (const name of Object.values(DEVICE_HEADERS)) {
      const headers = Object.fromEntries(Object.entries(SIGNED).filter(([key]) => key !== name));
      const response = await bff.inject({ url: "/api/accounts", headers });
      expect(response.statusCode, name).toBe(401);
    }
    expect(seen).toEqual([]);
  });

  it("sends the exact bytes of the body, and only the headers of the phone", async () => {
    const body = '{ "isImportant" : true }';
    const response = await bff.inject({
      method: "PATCH",
      url: `/api/messages/${ID}`,
      headers: {
        ...SIGNED,
        "content-type": "application/json",
        cookie: "inboxrove_session=x",
        origin: "https://evil.example",
        authorization: "Bearer x",
        "x-forwarded-for": "192.0.2.1",
      },
      payload: body,
    });
    expect(response.headers["set-cookie"]).toBeUndefined();
    expect(response.headers["cache-control"]).toBe("no-store");
    expect(seen[0]?.body).toBe(body);
    expect(Object.keys(seen[0]?.headers ?? {})).toEqual(expect.not.arrayContaining(["cookie"]));
    for (const name of ["cookie", "origin", "authorization", "x-forwarded-for"]) {
      expect(seen[0]?.headers[name], name).toBeUndefined();
    }
  });

  it("refuses a body that is too long or is not JSON", async () => {
    const send = (type: string, payload: string) =>
      bff.inject({
        method: "PATCH",
        url: `/api/messages/${ID}`,
        headers: { ...SIGNED, "content-type": type },
        payload,
      });
    expect((await send("application/json", "x".repeat(17_000))).statusCode).toBe(400);
    expect((await send("text/plain", "x")).statusCode).toBe(400);
    expect(seen).toEqual([]);
  });

  it("limits each address of a phone, and more strictly for a new phone", async () => {
    const connect = (address: string) =>
      bff.inject({
        method: "POST",
        url: CONNECT_DEVICE_ROUTE.split(" ")[1] ?? "",
        headers: { "content-type": "application/json", "x-forwarded-for": address },
        payload: "{}",
      });
    const statuses: number[] = [];
    for (let i = 0; i < 6; i += 1) statuses.push((await connect("192.0.2.1")).statusCode);
    expect(statuses).toEqual([200, 200, 200, 200, 200, 429]);
    expect((await connect("192.0.2.2")).statusCode).toBe(200);

    // A stranger cannot choose another address, because only the proxy tells it.
    const direct = await bff.inject({
      method: "POST",
      url: "/api/auth/devices",
      remoteAddress: "192.0.2.1",
      headers: { "content-type": "application/json", "x-forwarded-for": "192.0.2.3" },
      payload: "{}",
    });
    expect(direct.statusCode).toBe(429);

    const unknown: number[] = [];
    for (let i = 0; i < 241; i += 1) {
      unknown.push((await bff.inject({ url: `/scan/${i}` })).statusCode);
    }
    expect(unknown[239]).toBe(404);
    expect(unknown[240]).toBe(429);
  });

  it("gives a safe error when the API does not answer or sends the phone away", async () => {
    const redirected = await bff.inject({ url: "/api/accounts?redirect", headers: SIGNED });
    expect(redirected.statusCode).toBe(503);
    hangs = true;
    const slow = await bff.inject({ url: "/api/accounts", headers: SIGNED });
    expect(slow.statusCode).toBe(503);
    expect(slow.json()).toMatchObject({ code: "service_unavailable", retryable: true });
    expect(slow.body).not.toContain("127.0.0.1");
  });

  it("logs the route and the phone, but no search words and no signature", async () => {
    await bff.inject({ url: "/api/messages?q=private-words", headers: SIGNED });
    const text = logs.join("\n");
    expect(text).toContain("GET /api/messages");
    expect(text).toContain(`v-${DEVICE_HEADERS.id}`);
    expect(text).not.toContain("private-words");
    expect(text).not.toContain(`v-${DEVICE_HEADERS.signature}`);
  });
});

describe("Settings of the BFF", () => {
  it("has safe defaults and needs the address of the API", () => {
    expect(loadBffConfig({ BFF_API_URL: "http://api:3000" })).toMatchObject({
      BFF_HOST: "127.0.0.1",
      BFF_PORT: 3001,
      BFF_TRUSTED_PROXIES: [],
    });
    expect(() => loadBffConfig({})).toThrow("API_URL");
    expect(() => loadBffConfig({ BFF_API_URL: "http://api:3000/path" })).toThrow("API_URL");
    expect(() =>
      loadBffConfig({ BFF_API_URL: "http://api:3000", BFF_TRUSTED_PROXIES: "all" }),
    ).toThrow("BFF_TRUSTED_PROXIES");
  });
});

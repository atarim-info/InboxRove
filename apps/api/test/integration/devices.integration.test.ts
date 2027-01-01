import { generateKeyPairSync } from "node:crypto";
import process from "node:process";
import { DEVICE_HEADERS, DEVICE_ROUTES, createLogger } from "@inboxrove/core";
import {
  COLLECTIONS,
  connectDatabase,
  migrateDatabase,
  provisionLocalOwner,
  type DatabaseConnection,
} from "@inboxrove/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp, hashPassword } from "../../src/index.js";
import {
  PASSWORD,
  TestPhone,
  addMail,
  PHONE_URL,
  signIn,
  testAccount,
  testMessage,
  testOptions,
} from "./test-app.js";

const mongoUri = process.env.MONGO_URI ?? "mongodb://127.0.0.1:27017/?replicaSet=rs0";
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

describe("Phones", () => {
  let connection: DatabaseConnection;
  let passwordHash: string;
  let ownerId: string;
  let now: Date;
  let logs: string[];
  let app: Awaited<ReturnType<typeof buildApp>>;
  let browser: Record<string, string>;
  let phone: TestPhone;

  beforeAll(async () => {
    connection = await connectDatabase(mongoUri, "inboxrove_devices_test");
    await connection.db.dropDatabase();
    await migrateDatabase(connection.db);
    passwordHash = await hashPassword(PASSWORD);
  });
  beforeEach(async () => {
    for (const name of [COLLECTIONS.deviceNonce, COLLECTIONS.mailAccount]) {
      await connection.db.collection(name).deleteMany({});
    }
    ({ ownerId } = await provisionLocalOwner(connection, passwordHash));
    now = new Date();
    logs = [];
    app = await buildApp(
      testOptions(connection, {
        logger: createLogger({ destination: { write: (line: string) => void logs.push(line) } }),
        now: () => now,
      }),
    );
    browser = await signIn(app);
    phone = newPhone();
  });
  afterAll(async () => {
    await connection.db.dropDatabase();
    await connection.close();
  });

  const newPhone = () =>
    new TestPhone(
      () => app,
      () => now,
    );
  const makeCode = async () =>
    (await app.inject({ method: "POST", url: "/api/auth/pairing-codes", headers: browser })).json<{
      code: string;
      expiresAt: string;
    }>();
  const connect = (payload: object, headers: Record<string, string> = {}) =>
    app.inject({
      method: "POST",
      url: "/api/auth/devices",
      headers,
      payload: { name: "Phone", publicKey: phone.publicKey, ...payload },
    });
  const statusOf = async (device: TestPhone) =>
    (await device.send("GET", "/api/accounts")).statusCode;
  const deviceCount = () => connection.db.collection(COLLECTIONS.ownerDevice).countDocuments();

  describe("connecting", () => {
    it("adds a phone with a code of the browser, and the phone can then read", async () => {
      const response = await phone.connect(browser, " My phone ");
      expect(response.statusCode, response.body).toBe(201);
      expect(response.cookies).toEqual([]);
      const device = {
        id: phone.id,
        name: "My phone",
        createdAt: now.toISOString(),
        lastSeenAt: now.toISOString(),
        expiresAt: new Date(now.getTime() + 90 * DAY_MS).toISOString(),
      };
      expect(response.json()).toEqual(device);
      expect(await statusOf(phone)).toBe(200);
      const list = await app.inject({ url: "/api/auth/devices", headers: browser });
      expect(list.json()).toEqual({ devices: [device] });
    });

    it("accepts a code one time, and only for 5 minutes", async () => {
      const used = await makeCode();
      expect((await connect({ code: used.code })).statusCode).toBe(201);
      expect((await connect({ code: used.code })).json()).toMatchObject({
        code: "invalid_pairing_code",
      });

      const replaced = await makeCode();
      const late = await makeCode();
      expect((await connect({ code: replaced.code })).statusCode).toBe(401);
      now = new Date(late.expiresAt);
      expect((await connect({ code: late.code })).statusCode).toBe(401);
      expect(await deviceCount()).toBe(1);
    });

    it("gives the address for phones with the code, and no code without this setting", async () => {
      expect(await makeCode()).toMatchObject({ url: PHONE_URL });
      const unset = await buildApp(testOptions(connection, { phoneUrl: undefined }));
      const headers = await signIn(unset);
      const response = await unset.inject({
        method: "POST",
        url: "/api/auth/pairing-codes",
        headers,
      });
      await unset.close();
      expect(response.statusCode).toBe(400);
      expect(response.json()).toMatchObject({ code: "phone_not_configured" });
    });

    it("connects only one of two phones that use the same code together", async () => {
      const { code } = await makeCode();
      const statuses = await Promise.all([connect({ code }), connect({ code })]);
      expect(statuses.map(({ statusCode }) => statusCode).sort()).toEqual([201, 401]);
      expect(await deviceCount()).toBe(1);
    });

    it("refuses a wrong key, a request without a name and another website", async () => {
      const { code } = await makeCode();
      const other = generateKeyPairSync("ec", { namedCurve: "secp384r1" }).publicKey;
      for (const publicKey of [
        "not-a-key",
        other.export({ format: "der", type: "spki" }).toString("base64url"),
      ]) {
        expect((await connect({ code, publicKey })).statusCode).toBe(400);
      }
      expect((await connect({ code, name: "  " })).statusCode).toBe(400);
      for (const origin of ["https://evil.example", "null"]) {
        expect((await connect({ code }, { origin })).statusCode).toBe(403);
      }
      // None of these requests used the code.
      expect((await connect({ code })).statusCode).toBe(201);
    });

    it("limits the attempts", async () => {
      const statuses: number[] = [];
      for (let i = 0; i < 11; i += 1) {
        statuses.push((await connect({ code: "wrong" })).statusCode);
      }
      expect(statuses).toEqual([...Array<number>(10).fill(401), 429]);
    });

    it("never stores or logs the code, and never logs a signature", async () => {
      const { code } = await makeCode();
      const pairing = await connection.db.collection(COLLECTIONS.devicePairing).find().toArray();
      await connect({ code });
      await phone.connect(browser);
      const headers = phone.headersFor("GET", "/api/accounts");
      await app.inject({ url: "/api/accounts", headers });
      const text = JSON.stringify([pairing, logs]);
      expect(text).toContain("Device connected");
      expect(text).not.toContain(code);
      expect(text).not.toContain(headers[DEVICE_HEADERS.signature]);
    });
  });

  describe("a signed request", () => {
    const url = "/api/messages?limit=5";
    beforeEach(async () => {
      await phone.connect(browser);
    });
    const get = async (headers: Record<string, string>, address = url) =>
      (await app.inject({ url: address, headers })).statusCode;

    it("works only one time", async () => {
      const headers = phone.headersFor("GET", url);
      expect(await get(headers)).toBe(200);
      expect(await get(headers)).toBe(401);
    });

    it("is refused after each change, and without one of the headers", async () => {
      const other = newPhone();
      await other.connect(browser, "Other");
      const fresh = () => phone.headersFor("GET", url);
      expect(await get(fresh(), "/api/messages?limit=6")).toBe(401);
      expect(await get(phone.headersFor("POST", url))).toBe(401);
      expect(await get({ ...fresh(), [DEVICE_HEADERS.id]: other.id })).toBe(401);
      expect(await get({ ...fresh(), [DEVICE_HEADERS.nonce]: "n".repeat(24) })).toBe(401);
      expect(await get({ ...fresh(), [DEVICE_HEADERS.time]: String(now.getTime() + 1) })).toBe(401);
      for (const name of Object.values(DEVICE_HEADERS)) {
        const rest = Object.entries(fresh()).filter(([key]) => key !== name);
        expect(await get(Object.fromEntries(rest)), name).toBe(401);
      }
      expect(await get(fresh())).toBe(200);
    });

    it("is refused if the clock differs by more than 2 minutes", async () => {
      const at = (minutes: number) =>
        phone.headersFor("GET", url, "", new Date(now.getTime() + minutes * MINUTE_MS));
      expect(await get(at(-1.9))).toBe(200);
      expect(await get(at(1.9))).toBe(200);
      expect(await get(at(-2.1))).toBe(401);
      expect(await get(at(2.1))).toBe(401);
    });

    it("does not fall back to the cookie of a browser", async () => {
      const headers = { ...browser, [DEVICE_HEADERS.id]: phone.id };
      expect(await get(headers)).toBe(401);
    });

    it("changes a message only with the body that the phone signed", async () => {
      const account = testAccount(ownerId);
      const message = testMessage(account);
      await addMail(connection, account, [message]);
      const address = `/api/messages/${message.id}`;
      const body = JSON.stringify({ isImportant: true });
      const send = (headers: Record<string, string>, payload: string) =>
        app.inject({ method: "PATCH", url: address, headers, payload });

      const other = JSON.stringify({ isImportant: false });
      expect((await send(phone.headersFor("PATCH", address, body), other)).statusCode).toBe(401);
      const done = await phone.send("PATCH", address, body);
      expect(done.statusCode, done.body).toBe(200);
      expect(done.json()).toMatchObject({ isImportant: true });

      const long = JSON.stringify({ isImportant: false, filler: "x".repeat(17_000) });
      expect((await phone.send("PATCH", address, long)).statusCode).toBe(400);
      // A request without a body also works.
      const refresh = await phone.send("POST", `/api/accounts/${account.id}/refresh`);
      expect(refresh.statusCode, refresh.body).toBe(202);
    });
  });

  it("gives a phone only the permitted routes", async () => {
    const routes = app.registeredRoutes.map(({ method, url }) => `${method} ${url}`);
    expect(routes).toEqual(expect.arrayContaining([...DEVICE_ROUTES]));
    await phone.connect(browser);
    const refused = routes.filter(
      (route) =>
        !(DEVICE_ROUTES as readonly string[]).includes(route) &&
        !["/healthz", "/readyz", "/metrics", "/login"].some((end) => route.endsWith(end)) &&
        route !== "POST /api/auth/devices",
    );
    expect(refused.length).toBeGreaterThan(8);
    for (const route of [...refused, "GET /api/unknown"]) {
      const [method, pattern] = route.split(" ") as ["GET", string];
      const response = await phone.send(method, pattern.replace(":id", phone.id));
      expect(response.statusCode, route).toBe(404);
      expect(response.json(), route).toMatchObject({ code: "not_found" });
    }
    expect(await statusOf(phone)).toBe(200);
  });

  describe("ending the access", () => {
    it("blocks one phone at once, and keeps the other one", async () => {
      const lost = newPhone();
      await phone.connect(browser, "Kept");
      await lost.connect(browser, "Lost");
      const block = () =>
        app.inject({ method: "DELETE", url: `/api/auth/devices/${lost.id}`, headers: browser });
      expect((await block()).statusCode).toBe(204);
      expect((await block()).statusCode).toBe(404);
      expect(await statusOf(lost)).toBe(401);
      expect(await statusOf(phone)).toBe(200);
    });

    it("lets a phone sign out itself", async () => {
      await phone.connect(browser);
      expect((await phone.send("POST", "/api/auth/logout")).statusCode).toBe(204);
      expect(await statusOf(phone)).toBe(401);
      expect((await app.inject({ url: "/api/accounts", headers: browser })).statusCode).toBe(200);
    });

    it("ends 90 days after the last request", async () => {
      await phone.connect(browser);
      now = new Date(now.getTime() + 89 * DAY_MS);
      expect(await statusOf(phone)).toBe(200);
      now = new Date(now.getTime() + 89 * DAY_MS);
      expect(await statusOf(phone)).toBe(200);
      now = new Date(now.getTime() + 90 * DAY_MS);
      expect(await statusOf(phone)).toBe(401);
      browser = await signIn(app);
      const list = await app.inject({ url: "/api/auth/devices", headers: browser });
      expect(list.json()).toEqual({ devices: [] });
    });

    it("ends after a change of the owner password, together with an open code", async () => {
      await phone.connect(browser);
      const { code } = await makeCode();
      await provisionLocalOwner(connection, passwordHash);
      expect(await statusOf(phone)).toBe(401);
      expect((await connect({ code })).statusCode).toBe(401);
    });
  });
});

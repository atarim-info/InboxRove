import process from "node:process";
import {
  connectDatabase,
  migrateDatabase,
  provisionLocalOwner,
  recordHeartbeat,
  type DatabaseConnection,
} from "@inboxrove/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadApiOperations } from "../../../../packages/test-kit/src/index.js";
import { buildApp, hashPassword } from "../../src/index.js";
import {
  ORIGIN,
  PASSWORD,
  TestPhone,
  addMail,
  testAccount,
  testMessage,
  testOptions,
} from "./test-app.js";

const mongoUri = process.env.MONGO_URI ?? "mongodb://127.0.0.1:27017/?replicaSet=rs0";

type App = Awaited<ReturnType<typeof buildApp>>;
type Response = Awaited<ReturnType<App["inject"]>>;

describe("API contract (docs/api/openapi.yaml)", () => {
  const operations = loadApiOperations();
  const existing = operations.filter(({ isPlanned }) => !isPlanned);
  let connection: DatabaseConnection;
  let app: App;
  let messageId: string;

  beforeAll(async () => {
    connection = await connectDatabase(mongoUri, "inboxrove_contract_integration_test");
    await connection.db.dropDatabase();
    await migrateDatabase(connection.db);
    const { ownerId } = await provisionLocalOwner(connection, await hashPassword(PASSWORD));
    const account = testAccount(ownerId);
    const message = testMessage(account);
    messageId = message.id;
    await addMail(connection, account, [message]);
    await recordHeartbeat(connection.db, new Date());
    app = await buildApp(testOptions(connection));
  });

  afterAll(async () => {
    await app.close();
    await connection.db.dropDatabase();
    await connection.close();
  });

  const expectContract = (id: string, response: Response) => {
    const operation = existing.find((item) => item.id === id);
    if (!operation) throw new Error(`The description has no existing operation ${id}`);
    const isJson = String(response.headers["content-type"]).startsWith("application/json");
    const body: unknown =
      response.body === "" ? undefined : isJson ? response.json() : response.body;
    expect(operation.checkResponse(response.statusCode, body), id).toEqual([]);
  };

  it("describes exactly the routes of the server", () => {
    const described = existing.map(({ method, path }) => `${method} ${path}`);
    const registered = app.registeredRoutes.map(
      ({ method, url }) => `${method} ${url.replace(/:(\w+)/g, "{$1}")}`,
    );
    expect(registered.sort(), "Update docs/api/openapi.yaml").toEqual(described.sort());
  });

  it("agrees with the success and the error response of each route", async () => {
    const login = await app.inject({
      method: "POST",
      url: "/api/auth/login",
      headers: { origin: ORIGIN },
      payload: { password: PASSWORD },
    });
    const { csrfToken } = login.json<{ csrfToken: string }>();
    const cookie = String(login.headers["set-cookie"]).split(";")[0] ?? "";
    const headers = { origin: ORIGIN, cookie, "x-csrf-token": csrfToken };

    const addObjectFor = async (path: string): Promise<string> => {
      if (path.startsWith("/api/messages/{id}")) return messageId;
      if (path === "/api/auth/devices/{id}") {
        const phone = new TestPhone(() => app);
        await phone.connect(headers);
        return phone.id;
      }
      if (!path.startsWith("/api/accounts/")) throw new Error(`Add a test object for ${path}`);
      const setup = path.endsWith("/authorize")
        ? { connectorKind: "gmail", label: "Gmail" }
        : (existing.find(({ id }) => id === "createAccount")?.requestExample as object);
      const url = "/api/accounts";
      const created = await app.inject({ method: "POST", url, headers, payload: setup });
      return created.json<{ id: string }>().id;
    };
    const results = new Map<string, Response[]>([
      ["login", [login, await app.inject({ method: "POST", url: "/api/auth/login" })]],
    ]);
    // The logout ends the session, so it comes last.
    const others = existing.filter(({ id }) => id !== "login" && id !== "logout");
    for (const { id, method, path, requestExample } of [
      ...others,
      ...existing.filter((operation) => operation.id === "logout"),
    ]) {
      // Each operation gets a new object, so the order of the operations is not important.
      const url = path.includes("{") ? path.replace("{id}", await addObjectFor(path)) : path;
      let payload = requestExample as object | undefined;
      if (id === "connectDevice") {
        const url = "/api/auth/pairing-codes";
        const made = await app.inject({ method: "POST", url, headers });
        const { publicKey } = new TestPhone(() => app);
        payload = { ...payload, code: made.json<{ code: string }>().code, publicKey };
      }
      if (id === "acknowledgeAccount") {
        const list = await app.inject({ url: "/api/messages", headers });
        const { accounts } = list.json<{
          accounts: { accountId: string; publicationToken: string }[];
        }>();
        const account = accounts.find(({ accountId }) => url.includes(accountId));
        payload = { publicationToken: account?.publicationToken };
      }
      const request = { method: method as "GET", url, ...(payload && { payload }) };
      // The code of a phone works one time, so the refused request has none.
      const refused = await app.inject(
        id === "connectDevice" ? { ...request, payload: {} } : request,
      );
      results.set(id, [await app.inject({ ...request, headers }), refused]);
    }

    expect([...results.keys()].sort()).toEqual(existing.map(({ id }) => id).sort());
    for (const { id, isPublic, successStatus } of existing) {
      const [success, refused] = results.get(id) ?? [];
      if (!success || !refused) throw new Error(`No result for ${id}`);
      expect(success.statusCode, id).toBe(successStatus);
      if (!isPublic) expect(refused.statusCode, id).toBe(401);
      expectContract(id, success);
      expectContract(id, refused);
    }
  });
});

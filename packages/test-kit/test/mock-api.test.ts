import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { MOCK_WRONG_PASSWORD, loadApiOperations, startMockApi } from "../src/index.js";

const operations = loadApiOperations();
const byId = (id: string) => {
  const operation = operations.find((item) => item.id === id);
  if (!operation) throw new Error(`No operation ${id}`);
  return operation;
};

describe("docs/api/openapi.yaml", () => {
  it.each(operations.map((operation) => [operation.id, operation] as const))(
    "has correct examples for %s",
    (_id, operation) => {
      expect(operation.checkRequest(operation.requestExample)).toEqual([]);
      expect(operation.checkResponse(operation.successStatus, operation.responseExample)).toEqual(
        [],
      );
    },
  );

  it("finds a response that is not correct", () => {
    const { checkResponse } = byId("getSession");
    expect(checkResponse(200, { ownerId: "x" })).not.toEqual([]);
    expect(checkResponse(200, undefined)).not.toEqual([]);
    expect(checkResponse(201, byId("getSession").responseExample)).not.toEqual([]);
    expect(checkResponse(404, { message: "no code" })).not.toEqual([]);
    expect(byId("logout").checkResponse(204, {})).not.toEqual([]);
  });

  it("never returns a password", () => {
    for (const operation of operations) {
      expect(JSON.stringify(operation.responseExample) ?? "").not.toMatch(/password/i);
    }
    const account = byId("createAccount").responseExample as object;
    expect(byId("createAccount").checkResponse(201, { ...account, password: "x" })).not.toEqual([]);
  });
});

describe("Mock API", () => {
  let api: Awaited<ReturnType<typeof startMockApi>>;
  const call = (method: string, path: string, init: { body?: unknown; headers?: object } = {}) =>
    fetch(api.url + path, {
      method,
      headers: { "content-type": "application/json", ...init.headers },
      ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
    });

  beforeAll(async () => {
    api = await startMockApi();
  });
  afterAll(async () => {
    await api.close();
  });

  const signIn = async () => {
    const response = await call("POST", "/api/auth/login", { body: { password: "any" } });
    const { csrfToken } = (await response.json()) as { csrfToken: string };
    const cookie = response.headers.get("set-cookie")?.split(";")[0] ?? "";
    return { cookie, "x-csrf-token": csrfToken };
  };

  it("answers every operation with its example after the sign-in", async () => {
    const headers = await signIn();
    for (const operation of operations) {
      const path = operation.path.replace("{id}", "5b0f5b7e-7a55-4c0e-9a5e-0f4c1f3f0a01");
      const response = await call(operation.method, path, {
        headers,
        body: operation.requestExample,
      });
      const text = await response.text();
      expect(response.status, operation.id).toBe(operation.successStatus);
      const isJson = response.headers.get("content-type")?.startsWith("application/json");
      const body: unknown = isJson ? JSON.parse(text) : text || undefined;
      expect(body).toEqual(operation.responseExample);
    }
  });

  it("has the sign-in and CSRF rules of the real server", async () => {
    const codeOf = async (response: Response) => [
      response.status,
      ((await response.json()) as { code: string }).code,
    ];
    expect(await codeOf(await call("GET", "/api/accounts"))).toEqual([401, "unauthenticated"]);
    const wrong = { password: MOCK_WRONG_PASSWORD };
    expect(await codeOf(await call("POST", "/api/auth/login", { body: wrong }))).toEqual([
      401,
      "invalid_credentials",
    ]);
    expect(await codeOf(await call("POST", "/api/auth/login", { body: {} }))).toEqual([
      400,
      "invalid_request",
    ]);
    const { cookie } = await signIn();
    expect(await codeOf(await call("POST", "/api/auth/logout", { headers: { cookie } }))).toEqual([
      403,
      "csrf_rejected",
    ]);
    expect(await codeOf(await call("GET", "/api/nothing", { headers: { cookie } }))).toEqual([
      404,
      "not_found",
    ]);
  });
});

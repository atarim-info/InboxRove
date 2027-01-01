import { type ApiClient, ApiRequestError } from "@inboxrove/client";
import { MOCK_WRONG_PASSWORD, startMockApi } from "@inboxrove/test-kit";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createApiClient } from "../src/api/client.js";

let api: Awaited<ReturnType<typeof startMockApi>>;
let requests: { path: string; method: string; headers: Headers }[];
let cookie: string;
let onUnauthenticated: ReturnType<typeof vi.fn<() => void>>;
let client: ApiClient;

/** Does what a browser does: it adds the address of the page and keeps the session cookie. */
const browserFetch: typeof fetch = async (input, init) => {
  const headers = new Headers(init?.headers);
  requests.push({
    path: String(input),
    method: init?.method ?? "GET",
    headers: new Headers(headers),
  });
  if (cookie) headers.set("cookie", cookie);
  const response = await fetch(`${api.url}${String(input)}`, { ...init, headers });
  cookie = response.headers.get("set-cookie")?.split(";")[0] ?? cookie;
  return response;
};

const answer = (status: number, body?: unknown): Response =>
  new Response(body === undefined ? null : JSON.stringify(body), { status });

const errorAnswer = (status: number, code: string): Response =>
  answer(status, { code, message: "Safe text", retryable: false, requestId: "request-1" });

const session = (csrfToken: string) => ({
  ownerId: "owner",
  expiresAt: "2026-12-31T00:00:00.000Z",
  csrfToken,
});

beforeAll(async () => {
  api = await startMockApi();
});
afterAll(() => api.close());

beforeEach(() => {
  requests = [];
  cookie = "";
  onUnauthenticated = vi.fn();
  client = createApiClient({ fetch: browserFetch, onUnauthenticated });
});

describe("API client with the mock server", () => {
  it("sends the CSRF token of the login with a request that changes data", async () => {
    await client.request("login", { body: { password: "any" } });
    await client.request("refreshAccount", { params: { id: "account-1" } });

    expect(requests.map((request) => request.headers.get("x-csrf-token"))).toEqual([
      null,
      "example-csrf-token",
    ]);
  });

  it("gets the CSRF token from the session after the page loads again", async () => {
    await client.request("login", { body: { password: "any" } });
    const reloaded = createApiClient({ fetch: browserFetch, onUnauthenticated });

    await reloaded.request("getSession");
    await expect(reloaded.request("logout")).resolves.toBeUndefined();
  });

  it("does not send the CSRF token with a request that only reads", async () => {
    await client.request("login", { body: { password: "any" } });
    const { accounts } = await client.request("listAccounts");

    expect(accounts.length).toBeGreaterThan(0);
    expect(requests.at(-1)?.headers.has("x-csrf-token")).toBe(false);
  });

  it("reports a 401 so that the page can show the login", async () => {
    await expect(client.request("listAccounts")).rejects.toMatchObject({
      code: "unauthenticated",
      status: 401,
    });
    expect(onUnauthenticated).toHaveBeenCalledOnce();
  });

  it("does not report a wrong password as an ended session", async () => {
    await expect(
      client.request("login", { body: { password: MOCK_WRONG_PASSWORD } }),
    ).rejects.toMatchObject({ code: "invalid_credentials" });
    expect(onUnauthenticated).not.toHaveBeenCalled();
  });
});

describe("API client", () => {
  const clientFor = (...answers: (Response | Error)[]) => {
    const fetchStub = vi.fn<typeof fetch>(async () => {
      const next = answers.shift();
      if (!next) throw new Error("The test has no more answers");
      if (next instanceof Error) throw next;
      return next;
    });
    return { fetchStub, client: createApiClient({ fetch: fetchStub, onUnauthenticated }) };
  };

  it("encodes path and query values and leaves out empty query values", async () => {
    const { fetchStub, client } = clientFor(answer(200, {}), answer(200, {}));
    await client.request("getMessage", { params: { id: "a/b?c" } });
    await client.request("listMessages", { query: { q: "a&b", unread: true } });

    expect(fetchStub.mock.calls.map(([path]) => path)).toEqual([
      "/api/messages/a%2Fb%3Fc",
      "/api/messages?q=a%26b&unread=true",
    ]);
  });

  it("gets a new CSRF token and tries once more when the server refuses the old one", async () => {
    const { fetchStub, client } = clientFor(
      answer(200, session("old")),
      errorAnswer(403, "csrf_rejected"),
      answer(200, session("new")),
      answer(204),
    );
    await client.request("getSession");
    await client.request("logout");

    const last = fetchStub.mock.calls.at(-1);
    expect(last?.[0]).toBe("/api/auth/logout");
    expect(new Headers(last?.[1]?.headers).get("x-csrf-token")).toBe("new");
  });

  it("does not try again when the CSRF token is still the same", async () => {
    const { fetchStub, client } = clientFor(
      answer(200, session("same")),
      errorAnswer(403, "csrf_rejected"),
      answer(200, session("same")),
    );
    await client.request("getSession");

    await expect(client.request("logout")).rejects.toMatchObject({ code: "csrf_rejected" });
    expect(fetchStub).toHaveBeenCalledTimes(3);
  });

  it("gives one error type when the server does not answer", async () => {
    const { client } = clientFor(new TypeError("fetch failed"));
    const error = await client.request("listAccounts").catch((err: unknown) => err);

    expect(error).toBeInstanceOf(ApiRequestError);
    expect(error).toMatchObject({ code: "network_error", retryable: true });
  });

  it("gives one error type when the answer is not from the API", async () => {
    const { client } = clientFor(new Response("<h1>Bad gateway</h1>", { status: 502 }));

    await expect(client.request("listAccounts")).rejects.toMatchObject({
      code: "invalid_response",
      status: 502,
    });
  });

  it("does not turn a cancelled request into an API error", async () => {
    const controller = new AbortController();
    controller.abort();
    const { client } = clientFor(new DOMException("Aborted", "AbortError"));

    await expect(
      client.request("listAccounts", { signal: controller.signal }),
    ).rejects.toMatchObject({ name: "AbortError" });
  });
});

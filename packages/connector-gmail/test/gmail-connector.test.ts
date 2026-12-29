import type { PageRequest, SyncPage } from "@inboxrove/connector-contract";
import { findForbiddenGmailRequests } from "@inboxrove/connector-contract/testing";
import { beforeEach, describe, expect, it } from "vitest";
import { FakeGoogle } from "../../test-kit/src/index.js";
import { GoogleClient } from "../src/google-client.js";
import {
  GMAIL_SCOPE,
  GmailConnector,
  createAuthorizationUrl,
  signInCodeSecret,
} from "../src/index.js";

const REDIRECT = "http://localhost:3000/api/accounts/oauth/gmail/callback";
const HOUR_MS = 3_600_000;

let google: FakeGoogle;
let saved: string[];

const mail = (label: string, hoursAgo = 1) => ({
  headers: `From: sender@example.test\r\nTo: owner@example.test\r\nSubject: ${label}`,
  body: `Body of ${label}`,
  receivedAt: new Date(Date.now() - hoursAgo * HOUR_MS),
  unread: true,
});
const connect = (secret = JSON.stringify({ refreshToken: google.refreshToken })) =>
  new GmailConnector({
    clientId: google.clientId,
    clientSecret: google.clientSecret,
    secret,
    saveSecret: async (value) => void saved.push(value),
    fetch: google.fetch,
    timeoutMs: 2_000,
  });

async function pass(connector: GmailConnector, first: PageRequest) {
  const subjects: string[] = [];
  const removals: string[] = [];
  let request = first;
  for (;;) {
    const page: SyncPage = await connector.readPage(request);
    subjects.push(...page.upserts.map(({ subject }) => subject));
    removals.push(...page.removals);
    if (page.completedCursor !== undefined) {
      return { subjects, removals, cursor: page.completedCursor, truncated: page.truncated };
    }
    request = { kind: "continuation", continuation: page.continuation };
  }
}
const baseline = async (connector: GmailConnector, cap = 1_000) =>
  pass(connector, {
    kind: "baseline",
    session: await connector.beginBaseline({ days: 30 }, cap),
  });
const incremental = (cursor: string) => pass(connect(), { kind: "cursor", cursor });

beforeEach(() => {
  google = new FakeGoogle();
  saved = [];
});

describe("The sign-in", () => {
  const verifier = "fake-verifier-that-has-at-least-43-characters-1234";
  const authorize = () =>
    google.approve(
      createAuthorizationUrl({
        clientId: google.clientId,
        redirectUri: REDIRECT,
        state: "state-1",
        verifier,
      }),
    );

  it("asks only for the read-only scope, with PKCE", () => {
    const url = new URL(
      createAuthorizationUrl({ clientId: "id", redirectUri: REDIRECT, state: "s", verifier }),
    );
    expect(url.origin).toBe("https://accounts.google.com");
    expect(GMAIL_SCOPE).toBe("https://www.googleapis.com/auth/gmail.readonly");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      scope: GMAIL_SCOPE,
      code_challenge_method: "S256",
      access_type: "offline",
    });
    expect(url.href).not.toContain(verifier);
  });

  it("changes the code into a refresh token one time", async () => {
    const { code } = authorize();
    const secret = signInCodeSecret({ code, verifier, redirectUri: REDIRECT });
    expect(await connect(secret).testConnection()).toEqual({ status: "supported" });
    expect(saved).toEqual([JSON.stringify({ refreshToken: google.refreshToken })]);
    expect(await connect(saved[0]).testConnection()).toEqual({ status: "supported" });
    // Google accepts a code only one time.
    expect(await connect(secret).testConnection()).toMatchObject({ code: "auth_failed" });
  });

  it("refuses a code with another verifier", async () => {
    const { code } = authorize();
    const secret = signInCodeSecret({ code, verifier: "other", redirectUri: REDIRECT });
    expect(await connect(secret).testConnection()).toMatchObject({ code: "auth_failed" });
    expect(saved).toEqual([]);
  });

  it.each(["openid", `${GMAIL_SCOPE} https://mail.google.com/`])(
    "refuses a token with the scope %s",
    async (scope) => {
      google.scope = scope;
      expect(await connect().testConnection()).toMatchObject({ code: "auth_failed" });
    },
  );
});

describe("Errors of Google", () => {
  it.each([
    [{ status: 429, headers: { "retry-after": "90" } }, "rate_limited", 90_000],
    [{ status: 403, reason: "userRateLimitExceeded" }, "rate_limited", undefined],
    [{ status: 403, reason: "insufficientPermissions" }, "auth_failed", undefined],
    [{ status: 403, reason: "accessNotConfigured" }, "unsupported", undefined],
    [{ status: 403, reason: "domainPolicy" }, "unsupported", undefined],
    [{ status: 401 }, "auth_failed", undefined],
    [{ status: 503 }, "unavailable", undefined],
  ])("maps %j to %s", async (failure, code, retryAfterMs) => {
    google.failures.push(failure);
    const call = connect().beginBaseline({ days: 30 }, 10);
    await expect(call).rejects.toMatchObject({ name: "ConnectorError", code, retryAfterMs });
  });

  it("reads small pages at the permitted speed, and stops after a refusal", async () => {
    google.deliver(Array.from({ length: 60 }, (_, index) => mail(`Mail ${index}`)));
    const connector = new GmailConnector({
      clientId: google.clientId,
      clientSecret: google.clientSecret,
      secret: JSON.stringify({ refreshToken: google.refreshToken }),
      saveSecret: async () => undefined,
      fetch: google.fetch,
      // After 10 messages, one message each 10 ms.
      pace: { burst: 10, perMinute: 6_000 },
    });
    const session = await connector.beginBaseline({ days: 30 }, 1_000);
    const reads = () => google.trace.filter((line) => line.includes("/messages/")).length;
    const start = performance.now();
    const page = await connector.readPage({ kind: "baseline", session });
    expect(page.upserts).toHaveLength(50);
    expect(performance.now() - start).toBeGreaterThan(350);

    google.failures.push({ status: 403, reason: "rateLimitExceeded" });
    const before = reads();
    await expect(connector.readPage({ kind: "baseline", session })).rejects.toMatchObject({
      code: "rate_limited",
    });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(reads() - before).toBeLessThanOrEqual(11);
  });

  it("does not ask for a new sign-in when the client secret is wrong", async () => {
    Object.assign(google, { clientSecret: "changed" });
    const connector = new GmailConnector({
      clientId: google.clientId,
      clientSecret: "old",
      secret: JSON.stringify({ refreshToken: google.refreshToken }),
      saveSecret: async () => undefined,
      fetch: google.fetch,
    });
    expect(await connector.testConnection()).toMatchObject({ code: "unsupported" });
  });
});

describe("Changes after the baseline", () => {
  it("finds mail that goes to the archive and comes back", async () => {
    const [id = ""] = google.deliver([mail("One"), mail("Two")]);
    const first = await baseline(connect());
    google.setLabel(id, "INBOX", false);
    const second = await incremental(first.cursor);
    expect(second).toMatchObject({ subjects: [], removals: [id] });
    google.setLabel(id, "INBOX", true);
    expect(await incremental(second.cursor)).toMatchObject({ subjects: ["One"], removals: [] });
  });

  it("does not read messages of the archive again", async () => {
    const [id = ""] = google.deliver([mail("One")]);
    google.setLabel(id, "INBOX", false);
    const first = await baseline(connect());
    google.setLabel(id, "STARRED", true);
    google.trace.length = 0;
    await incremental(first.cursor);
    expect(google.trace.filter((line) => line.includes("/messages"))).toEqual([]);
  });

  it("starts again when the owner signs in with another Google account", async () => {
    const first = await baseline(connect());
    google.email = "other@example.test";
    await expect(incremental(first.cursor)).rejects.toMatchObject({ code: "cursor_invalid" });
  });

  it("removes a message that is now older than the window", async () => {
    const [old = ""] = google.deliver([mail("Old", 24 * 29), mail("New")]);
    const { cursor } = await baseline(connect());
    const state = JSON.parse(cursor) as { window: Record<string, number> };
    state.window[old] = Date.now() - 31 * 24 * HOUR_MS;
    const second = await incremental(JSON.stringify(state));
    expect(second.removals).toEqual([old]);
    expect((await incremental(second.cursor)).removals).toEqual([]);
  });

  it("tells that older messages are missing, also after the next pass", async () => {
    google.deliver([mail("1", 5), mail("2", 4), mail("3", 3)]);
    const first = await baseline(connect(), 2);
    expect(first).toMatchObject({ subjects: ["3", "2"], truncated: true });
    google.deliver([mail("4", 0)]);
    const second = await incremental(first.cursor);
    expect(second).toMatchObject({ subjects: ["4"], truncated: true });
    expect(Object.keys((JSON.parse(second.cursor) as { window: object }).window)).toHaveLength(2);
  });

  it("asks for a new sign-in when the old one has another permission", async () => {
    google.scope = "https://www.googleapis.com/auth/gmail.metadata";
    expect(await connect().testConnection()).toEqual({
      status: "authRequired",
      code: "auth_failed",
    });
  });

  it("reads the Inbox again after a version without snippets", async () => {
    google.deliver([mail("One")]);
    const session = await connect().beginBaseline({ days: 30 }, 10);
    const page = await connect().readPage({ kind: "baseline", session });
    const state = JSON.parse(page.completedCursor ?? "") as object;
    const cursor = JSON.stringify({ ...state, version: 1 });
    await expect(connect().readPage({ kind: "cursor", cursor })).rejects.toMatchObject({
      code: "cursor_invalid",
    });
  });

  it("decodes the characters that Gmail changes in a snippet", async () => {
    google.deliver([{ ...mail("One"), body: "Tom & Ann's list" }]);
    const connector = connect();
    const session = await connector.beginBaseline({ days: 30 }, 10);
    const page = await connector.readPage({ kind: "baseline", session });
    expect(page.upserts[0]?.snippet).toBe("Tom & Ann's list");
  });
});

describe("The full text", () => {
  const data = (text: string, encoding: BufferEncoding = "utf8") => ({
    data: Buffer.from(text, encoding).toString("base64url"),
  });
  const typed = (value: string) => [{ name: "Content-Type", value }];
  const read = async (payload: object, connector = connect()) => {
    const [id = ""] = google.deliver([{ ...mail("One"), payload }]);
    return connector.readText({ sourceKey: id, sourceEpoch: "any" });
  };

  it("reads the text part, and leaves the attachments out", async () => {
    const payload = {
      mimeType: "multipart/mixed",
      parts: [
        {
          mimeType: "multipart/alternative",
          parts: [
            { mimeType: "text/plain", filename: "", body: data("Grüße\r\nAnn") },
            { mimeType: "text/html", filename: "", body: data("<p>Grüße</p>") },
          ],
        },
        { mimeType: "text/plain", filename: "a.txt", body: { attachmentId: "x" } },
      ],
    };
    expect(await read(payload)).toEqual({ text: "Grüße\nAnn", isCut: false, links: [] });
    expect(google.trace.at(-1)).toMatch(/\/messages\/m\d+\?format=full$/);
  });

  it("reads text in the old charset, and text that Google changed to UTF-8", async () => {
    const headers = typed("text/plain; charset=windows-1251");
    const part = { mimeType: "text/plain", headers };
    const old = await read({ ...part, body: data("\xcf\xf0\xe8\xe2\xe5\xf2", "latin1") });
    expect(old?.text).toBe("Привет");
    expect((await read({ ...part, body: data("Привет") }))?.text).toBe("Привет");
  });

  it("does not use the code of a new sign-in", async () => {
    const secret = signInCodeSecret({ code: "c", verifier: "v", redirectUri: REDIRECT });
    const { clientId, clientSecret, fetch } = google;
    const connector = new GmailConnector({ clientId, clientSecret, fetch, secret });
    await expect(read({}, connector)).rejects.toMatchObject({ code: "unavailable" });
    expect(google.trace).toEqual([]);
  });
});

describe("The read-only guard", () => {
  const read = (path: string, query: [string, string][] = []) =>
    new GoogleClient({ fetch: google.fetch }).read(path, query, "t", new AbortController().signal);

  it.each([
    ["/gmail/v1/users/me/messages/send", []],
    ["/gmail/v1/users/me/messages/m1", []],
    ["/gmail/v1/users/me/messages/m1", [["format", "raw"]]],
    ["/gmail/v1/users/me/messages/m1/attachments/a1", [["format", "full"]]],
    ["/gmail/v1/users/me/messages/m1/trash", [["format", "metadata"]]],
    ["/gmail/v1/users/me/drafts", []],
    ["/gmail/v1/users/me/settings/filters", []],
    ["https://example.test/gmail/v1/users/me/profile", []],
  ] as [string, [string, string][]][])("refuses %s %j", async (path, query) => {
    await expect(read(path, query)).rejects.toMatchObject({ name: "ForbiddenRequestError" });
    expect(google.trace).toEqual([]);
  });

  it("has a second check that finds the same requests", () => {
    const base = "https://gmail.googleapis.com/gmail/v1/users/me";
    const forbidden = [
      `POST ${base}/messages/send`,
      `GET ${base}/messages/m1?format=raw`,
      `GET ${base}/messages/m1`,
      `GET ${base}/drafts`,
      `POST ${base}/watch`,
      "GET https://oauth2.googleapis.com/token",
    ];
    const permitted = [`GET ${base}/profile`, `GET ${base}/messages/m1?format=metadata`];
    expect(findForbiddenGmailRequests([...forbidden, ...permitted])).toEqual(forbidden);
  });
});

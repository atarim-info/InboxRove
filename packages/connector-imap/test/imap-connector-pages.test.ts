import type { MailConnector, PageRequest, SyncPage } from "@inboxrove/connector-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ImapTestServer, type TestServerMail } from "../../test-kit/src/index.js";
import {
  ConnectionLimiter,
  DestinationPolicy,
  ImapConnector,
  type ImapConnectorOptions,
  type LongSnippetFacts,
} from "../src/index.js";

const USER = "owner@example.test";
const PASSWORD = "fake-page-password";
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const mails = (count: number): TestServerMail[] =>
  Array.from({ length: count }, (_, index) => ({
    headers: `From: a@example.test\r\nSubject: Mail ${index}`,
    body: "Text",
    receivedAt: new Date(Date.now() - 60_000),
    unread: true,
  }));

async function setUp(options: Partial<ImapConnectorOptions> = {}, condstore = false) {
  const server = await ImapTestServer.start({ user: USER, password: PASSWORD, condstore });
  cleanups.push(() => server.close());
  const limiter = new ConnectionLimiter();
  const connect = (): ImapConnector => {
    const connector = new ImapConnector({
      accountId: "account-1",
      host: "127.0.0.1",
      port: server.port,
      user: USER,
      password: PASSWORD,
      security: "plaintext-for-tests",
      timeoutMs: 1_000,
      maxConnections: 1,
      limiter,
      destinations: new DestinationPolicy({
        allowedHosts: ["127.0.0.1"],
        allowLoopbackForTests: true,
      }),
      ...options,
    });
    cleanups.push(() => connector.closeOrCancel());
    return connector;
  };
  return { server, connect };
}

async function begin(connector: MailConnector): Promise<PageRequest> {
  return { kind: "baseline", session: await connector.beginBaseline({ days: 30 }, 1_000) };
}

async function readAll(connector: MailConnector, first: PageRequest): Promise<SyncPage[]> {
  const pages: SyncPage[] = [];
  let request = first;
  for (;;) {
    const page = await connector.readPage(request);
    pages.push(page);
    if (page.continuation === undefined) return pages;
    request = { kind: "continuation", continuation: page.continuation };
  }
}

const keysOf = (pages: readonly SyncPage[]) =>
  pages.flatMap(({ upserts }) => upserts.map(({ sourceKey }) => Number(sourceKey)));

const STYLE = `<html><head><style>${"p{color:red} ".repeat(400)}</style></head>`;
const designed = (body: string): TestServerMail => ({
  headers: "From: a@example.test\r\nContent-Type: text/html",
  body: `${STYLE}<body>${body}</body></html>`,
  receivedAt: new Date(Date.now() - 60_000),
  unread: true,
});
const longReads = (trace: readonly string[]) =>
  trace.filter((line) => line.includes("BODY.PEEK[TEXT]<0.32768>"));
const snippetsOf = (pages: readonly SyncPage[]) =>
  pages.flatMap(({ upserts }) => upserts.map(({ snippet }) => snippet));

describe("Snippets of designed messages", () => {
  it("reads more bytes only for the messages without a snippet", async () => {
    const facts: LongSnippetFacts[] = [];
    const { server, connect } = await setUp({ onLongSnippets: (item) => facts.push(item) });
    server.deliver([...mails(1), designed("<p>Hello</p>"), designed("<img src=x>")]);
    const connector = connect();
    const pages = await readAll(connector, await begin(connector));

    expect(snippetsOf(pages).sort()).toEqual(["Hello", "Text", undefined]);
    expect(longReads(server.trace)).toHaveLength(1);
    expect(longReads(server.trace)[0]).toMatch(/UID FETCH 2:3 /);
    expect(facts).toEqual([
      {
        messageCount: 2,
        withoutAnswer: 0,
        withoutBoundary: 0,
        foundCount: 1,
        missing: [{ hasAnswer: true, byteCount: expect.any(Number), partTypes: ["text/html"] }],
      },
    ]);
  });

  it("finds the parts when the server leaves the separator out of the header fields", async () => {
    const facts: LongSnippetFacts[] = [];
    const { server, connect } = await setUp({ onLongSnippets: (item) => facts.push(item) });
    const parts = (html: string) =>
      `--=_x1\r\nContent-Type: text/plain\r\n\r\n\r\n--=_x1\r\nContent-Type: text/html\r\n\r\n${html}\r\n--=_x1--`;
    const mail = designed("");
    const headers = "From: a@example.test\r\nContent-Type: multipart/alternative;";
    server.deliver([
      { ...mail, headers, body: parts("<p>Short</p>") },
      { ...mail, headers, body: parts(`${STYLE}<p>Long</p>`) },
    ]);
    const connector = connect();
    const pages = await readAll(connector, await begin(connector));
    expect(snippetsOf(pages).sort()).toEqual(["Long", "Short"]);
    expect(facts).toMatchObject([{ messageCount: 1, withoutBoundary: 1, foundCount: 1 }]);
    const { sourceEpoch } = pages[0] as SyncPage;
    expect(await connector.readText({ sourceKey: "2", sourceEpoch })).toMatchObject({
      text: "Long",
    });
  });

  it("uses groups of 20 messages", async () => {
    const { server, connect } = await setUp();
    server.deliver(Array.from({ length: 45 }, (_, index) => designed(`<p>Mail ${index}</p>`)));
    const connector = connect();
    const pages = await readAll(connector, await begin(connector));
    expect(snippetsOf(pages).every((text) => /^Mail \d+$/.test(text ?? ""))).toBe(true);
    expect(longReads(server.trace)).toHaveLength(3);
  });

  it("reads the window one time again after an update from an older version", async () => {
    const { server, connect } = await setUp({}, true);
    server.deliver([...mails(2), designed("<p>Hello</p>")]);
    const connector = connect();
    const last = (await readAll(connector, await begin(connector))).at(-1);
    const { snippetVersion, ...older } = JSON.parse(String(last?.completedCursor)) as object & {
      snippetVersion: number;
    };
    expect(snippetVersion).toBe(2);

    const again = await readAll(connector, { kind: "cursor", cursor: JSON.stringify(older) });
    expect(snippetsOf(again).sort()).toEqual(["Hello", "Text", "Text"]);
    expect(again.flatMap(({ removals }) => removals)).toEqual([]);
    const cursor = String(again.at(-1)?.completedCursor);
    expect(keysOf(await readAll(connector, { kind: "cursor", cursor }))).toEqual([]);
  });
});

describe("ImapConnector pages", () => {
  it("reads all pages with one sign-in, the newest first, and then closes", async () => {
    const { server, connect } = await setUp();
    server.deliver(mails(230));
    const connector = connect();
    const pages = await readAll(connector, await begin(connector));

    expect(keysOf(pages.slice(0, 1))).toContain(230);
    expect(new Set(keysOf(pages)).size).toBe(230);
    expect(server.signInCount).toBe(1);
    expect(server.trace.at(-1)).toBe("LOGOUT");
    await vi.waitFor(() => expect(server.openConnections).toBe(0));
  });

  it("signs in again when the server closed the connection between two pages", async () => {
    const { server, connect } = await setUp();
    server.deliver(mails(150));
    const connector = connect();
    const request = await begin(connector);
    server.dropConnections();
    await vi.waitFor(() => expect(server.openConnections).toBe(0));
    expect(keysOf(await readAll(connector, request))).toHaveLength(150);
    expect(server.signInCount).toBe(2);
  });

  it("closes a connection that waits too long, so that another connector can start", async () => {
    const { server, connect } = await setUp({ timeoutMs: 300 });
    server.deliver(mails(150));
    const request = await begin(connect());
    // The limiter permits one connection. The first connector did not close it.
    expect(keysOf(await readAll(connect(), request))).toHaveLength(150);
  });

  it("gives the place back after an error", async () => {
    const { server, connect } = await setUp({ timeoutMs: 200 });
    server.silent = true;
    await expect(begin(connect())).rejects.toMatchObject({ code: "timeout" });
    server.silent = false;
    await begin(connect());
  });

  it("reports a message that disappears during the baseline", async () => {
    const { server, connect } = await setUp();
    const uids = server.deliver(mails(150));
    const connector = connect();
    const request = await begin(connector);
    server.remove(uids[0] as number);
    const pages = await readAll(connector, request);
    expect(keysOf(pages)).not.toContain(uids[0]);
    expect(pages.flatMap(({ removals }) => removals)).toEqual([String(uids[0])]);
  });

  it("does not take a refused search for an empty mailbox", async () => {
    const { server, connect } = await setUp();
    server.deliver(mails(3));
    server.refuse = "UID SEARCH";
    await expect(begin(connect())).rejects.toMatchObject({ code: "unavailable" });
  });

  it.each(["", "{}", "not JSON", '{"version":2}', '{"version":1,"uidValidity":"1","window":"x"}'])(
    "asks for a new baseline for the damaged cursor %j",
    async (cursor) => {
      const { connect } = await setUp();
      await expect(connect().readPage({ kind: "cursor", cursor })).rejects.toMatchObject({
        code: "cursor_invalid",
      });
    },
  );

  describe.each([
    ["without CONDSTORE", false],
    ["with CONDSTORE", true],
  ])("in a later pass %s", (_name, condstore) => {
    const firstPass = async () => {
      const { server, connect } = await setUp({}, condstore);
      const uids = server.deliver(mails(150));
      const connector = connect();
      const pages = await readAll(connector, await begin(connector));
      server.trace.length = 0;
      const next = async (cursor = pages.at(-1)?.completedCursor ?? "") =>
        readAll(connect(), { kind: "cursor", cursor });
      return { server, uids, next };
    };
    const countOf = (server: ImapTestServer, text: string) =>
      server.trace.filter((line) => line.includes(text)).length;

    it("reads no message if nothing changed", async () => {
      const { server, next } = await firstPass();
      expect(await next()).toMatchObject([{ upserts: [], removals: [] }]);
      expect(countOf(server, "UID FETCH")).toBe(0);
      expect(countOf(server, "UNSEEN")).toBe(condstore ? 0 : 1);
    });

    it("reads only the messages with a change", async () => {
      const { server, uids, next } = await firstPass();
      server.setUnread(uids[3] as number, false);
      server.setUnread(uids[9] as number, false);
      const pages = await next();
      expect(keysOf(pages).sort()).toEqual([uids[3], uids[9]].sort());
      expect(pages[0]?.upserts.map(({ unread }) => unread)).toEqual([false, false]);

      server.setUnread(uids[3] as number, true);
      const last = await next(pages.at(-1)?.completedCursor);
      expect(keysOf(last)).toEqual([uids[3]]);
      expect(last[0]?.upserts[0]?.unread).toBe(true);
    });

    it("finds a change between the search and the fetch in the next pass", async () => {
      const { server, uids, next } = await firstPass();
      const uid = uids[3] as number;
      server.setUnread(uid, false);
      server.beforeCommand = (command) => {
        if (command.startsWith("UID FETCH")) server.setUnread(uid, true);
      };
      const pages = await next();
      expect(pages[0]?.upserts[0]?.unread).toBe(true);
      server.beforeCommand = undefined;
      server.setUnread(uid, false);
      const last = await next(pages.at(-1)?.completedCursor);
      expect(last[0]?.upserts[0]?.unread).toBe(false);
    });
  });
});

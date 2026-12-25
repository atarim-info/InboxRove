import { once } from "node:events";
import net from "node:net";
import process from "node:process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEV_SEED_ACCOUNTS, runReadOnlyImapSmoke } from "../../../test-kit/src/index.js";
import { SpikeImapClient, readInboxHeaders } from "../../spike/guarded-client.js";

const imapHost = process.env.GREENMAIL_HOST ?? "127.0.0.1";
const imapPort = Number(process.env.GREENMAIL_IMAP_PORT ?? "3143");

/** Sits between the client and the test server. Records the bytes that the client really sent. */
async function startRecordingProxy() {
  const chunks: Buffer[] = [];
  const sockets = new Set<net.Socket>();
  const server = net.createServer((client) => {
    const upstream = net.connect({ host: imapHost, port: imapPort });
    for (const socket of [client, upstream]) {
      sockets.add(socket);
      socket.on("error", () => socket.destroy());
    }
    client.on("data", (chunk) => chunks.push(chunk));
    client.pipe(upstream).pipe(client);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    port: (server.address() as net.AddressInfo).port,
    /** Each command line without its tag. */
    lines: () =>
      Buffer.concat(chunks)
        .toString("latin1")
        .split("\r\n")
        .filter(Boolean)
        .map((line) => line.replace(/^\S+ /, "")),
    close: async () => {
      for (const socket of sockets) socket.destroy();
      server.close();
      await once(server, "close");
    },
  };
}

describe("ImapFlow proof (T3.0)", () => {
  const account = DEV_SEED_ACCOUNTS[0];
  if (!account) throw new Error("The test kit has no seed account");
  const login = { user: account.imapUser, password: account.password };
  let proxy: Awaited<ReturnType<typeof startRecordingProxy>>;

  beforeEach(async () => {
    proxy = await startRecordingProxy();
  });
  afterEach(async () => {
    await proxy.close();
  });

  const connection = () => ({ host: "127.0.0.1", port: proxy.port, ...login });

  it("reads the seeded headers with EXAMINE and BODY.PEEK", async () => {
    const result = await readInboxHeaders(connection());

    expect(result.uidValidity).toBeGreaterThan(0n);
    expect(result.messages.length).toBeGreaterThanOrEqual(50);
    const headers = result.messages.map((message) => message.headers).join("\n");
    expect(headers).toContain("Subject: Dev seed message #07 for Alice Dev");
    expect(headers).toContain("Message-ID: <seed-alice-50@example.test>");

    const lines = proxy.lines();
    expect(lines).toContain("EXAMINE INBOX");
    const fetches = lines.filter((line) => line.includes("FETCH"));
    expect(fetches).toEqual([
      "UID FETCH 1:* (FLAGS INTERNALDATE UID BODY.PEEK[HEADER.FIELDS (DATE FROM TO SUBJECT MESSAGE-ID)])",
    ]);
  });

  it("does not change a \\Seen flag", async () => {
    const direct = { host: imapHost, port: imapPort, ...login };
    expect((await runReadOnlyImapSmoke(direct)).seenCount).toBe(0);

    await readInboxHeaders(connection());

    // The second read gets the flags of every message, after the first read is complete.
    const after = await readInboxHeaders(connection());
    expect(after.messages.length).toBeGreaterThanOrEqual(50);
    expect(after.messages.filter((message) => message.flags.includes("\\Seen"))).toEqual([]);
    expect((await runReadOnlyImapSmoke(direct)).seenCount).toBe(0);
  });

  it("sees every command before the network does, and keeps the password out of the trace", async () => {
    const { trace } = await readInboxHeaders(connection());

    const lines = proxy.lines();
    expect(lines.length).toBe(trace.length);
    for (const [index, command] of trace.entries()) {
      expect(lines[index]?.startsWith(command)).toBe(true);
    }
    expect(trace).toContain("EXAMINE");
    expect(JSON.stringify(trace)).not.toContain(account.password);
  });

  it("stops a forbidden command before it reaches the network", async () => {
    const client = new SpikeImapClient(connection());
    await client.connect();
    try {
      await client.openInboxReadOnly();
      // These calls would send STORE, SELECT and LIST. Some of them hide the error
      // and return false, so the proof is the record of refusals and the network bytes.
      await client.messageFlagsAdd("1", ["\\Seen"]).catch(() => undefined);
      await client.mailboxOpen("INBOX").catch(() => undefined);
      await client.list().catch(() => undefined);
    } finally {
      await client.logout();
    }

    expect(client.refused).toEqual(expect.arrayContaining(["STORE", "SELECT", "LIST"]));
    const sent = proxy.lines().join("\n");
    expect(sent).toContain("EXAMINE INBOX");
    expect(sent).not.toMatch(/\b(STORE|SELECT|LIST)\b/);
  });
});

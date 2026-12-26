import { once } from "node:events";
import net from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as publicApi from "../src/index.js";
import {
  DestinationPolicy,
  ForbiddenCommandError,
  createReadOnlyImapClient,
} from "../src/index.js";

const PASSWORD = "fake-guard-password";
const destinations = new DestinationPolicy({
  allowedHosts: ["127.0.0.1"],
  allowLoopbackForTests: true,
});
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

/** A small IMAP server with one message. It records each line that it receives. */
async function startServer(capabilities = "NAMESPACE") {
  const lines: string[] = [];
  const sockets = new Set<net.Socket>();
  const reply = (command: string): string => {
    if (command === "CAPABILITY") return `* CAPABILITY IMAP4rev1 ${capabilities}\r\n`;
    if (command === "NAMESPACE") return '* NAMESPACE (("" "/")) NIL NIL\r\n';
    if (command === "EXAMINE") return "* 1 EXISTS\r\n* OK [UIDVALIDITY 7] ok\r\n";
    if (command === "UID") return "* 1 FETCH (UID 5 FLAGS ())\r\n";
    return "";
  };
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("error", () => socket.destroy());
    socket.write("* OK ready\r\n");
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk.toString("latin1");
      const complete = buffer.split("\r\n");
      buffer = complete.pop() ?? "";
      for (const line of complete) {
        const [tag = "", command = ""] = line.split(" ");
        lines.push(line.slice(tag.length + 1));
        socket.write(`${reply(command)}${tag} OK done\r\n`);
      }
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  cleanups.push(async () => {
    for (const socket of sockets) socket.destroy();
    server.close();
    await once(server, "close");
  });
  return { lines, port: (server.address() as net.AddressInfo).port };
}

function clientFor(port: number, security: "tls" | "plaintext-for-tests" = "plaintext-for-tests") {
  return createReadOnlyImapClient({
    host: "127.0.0.1",
    port,
    user: "alice",
    password: PASSWORD,
    security,
    timeoutMs: 1_000,
    destinations,
  });
}

/** Calls the internal function that every ImapFlow command goes through. */
function sendDirectly(client: object, command: string, attributes?: unknown): Promise<unknown> {
  const exec = Reflect.get(client, "exec") as (...args: unknown[]) => Promise<unknown>;
  return Reflect.apply(exec, client, [command, attributes]);
}

describe("createReadOnlyImapClient", () => {
  it.each([
    "SELECT",
    "STORE",
    "UID STORE",
    "COPY",
    "UID COPY",
    "MOVE",
    "UID MOVE",
    "APPEND",
    "EXPUNGE",
    "UID EXPUNGE",
    "DELETE",
    "CREATE",
    "RENAME",
    "SUBSCRIBE",
    "UNSUBSCRIBE",
    "IDLE",
  ])("throws for %s, sends nothing and closes the connection", async (command) => {
    const { lines, port } = await startServer();
    const client = clientFor(port);
    await client.connect();
    await client.openInbox();
    const before = [...lines];

    await expect(sendDirectly(client, command)).rejects.toThrow(ForbiddenCommandError);
    // The library itself closes a quiet connection after its time limit, which is longer.
    await vi.waitFor(() => expect(Reflect.get(client, "usable")).toBe(false), { timeout: 300 });

    expect(lines).toEqual(before);
    expect(client.refusals).toHaveLength(1);
  });

  it("throws for a fetch of BODY[] without PEEK, and sends nothing", async () => {
    const { lines, port } = await startServer();
    const client = clientFor(port);
    await client.connect();
    await client.openInbox();
    const before = [...lines];
    const attributes = [
      { type: "SEQUENCE", value: "5" },
      { type: "ATOM", value: "BODY", section: [] },
    ];
    await expect(sendDirectly(client, "UID FETCH", attributes)).rejects.toThrow(
      ForbiddenCommandError,
    );
    expect(lines).toEqual(before);
  });

  it("records each command that the server gets, without the password", async () => {
    const { lines, port } = await startServer(
      "NAMESPACE ID ENABLE CONDSTORE COMPRESS=DEFLATE IDLE",
    );
    const client = clientFor(port);
    await client.connect();
    const mailbox = await client.openInbox();
    expect(mailbox.uidValidity).toBe(7n);
    for await (const message of client.fetch("5", { flags: true }, { uid: true })) {
      expect(message.uid).toBe(5);
    }
    await client.logout();

    expect(client.refusals).toEqual([]);
    expect(lines).toHaveLength(client.trace.length);
    for (const [index, line] of client.trace.entries()) {
      const name = line.split(" (")[0] ?? "";
      expect(lines[index]?.startsWith(name)).toBe(true);
    }
    expect(client.trace).toContain("UID FETCH 5 (FLAGS UID)");
    expect(lines.join("\n")).toContain(PASSWORD);
    expect(client.trace.join("\n")).not.toContain(PASSWORD);
    expect(lines.filter((line) => line.startsWith("ID "))).toEqual([
      'ID ("name" "InboxRove")',
      'ID ("name" "InboxRove")',
    ]);
  });

  it("works with a server that has no NAMESPACE, without LIST", async () => {
    const { lines, port } = await startServer("");
    const client = clientFor(port);
    await client.connect();
    await client.openInbox();
    await client.logout();
    expect(lines).toContain("EXAMINE INBOX");
    expect(lines.join("\n")).not.toContain("LIST");
    expect(client.refusals).toHaveLength(1);
  });

  it("does not ask for EMAILID from a server that has OBJECTID", async () => {
    const { lines, port } = await startServer("NAMESPACE OBJECTID");
    const client = clientFor(port);
    await client.connect();
    await client.openInbox();
    for await (const message of client.fetch("5", { flags: true }, { uid: true })) {
      expect(message.uid).toBe(5);
    }
    await client.logout();
    expect(lines).toContain("UID FETCH 5 (FLAGS UID)");
  });

  it("uses TLS by default, so a server without TLS gets no command", async () => {
    const { lines, port } = await startServer();
    const client = createReadOnlyImapClient({
      host: "127.0.0.1",
      port,
      user: "alice",
      password: PASSWORD,
      timeoutMs: 500,
      destinations,
    });
    await expect(client.connect()).rejects.toThrow();
    expect(lines.join("\n")).not.toContain("LOGIN");
  });

  it("exports no raw client", () => {
    expect(Object.keys(publicApi).sort()).toEqual([
      "ConnectionLimiter",
      "DestinationError",
      "DestinationPolicy",
      "ForbiddenCommandError",
      "ImapConnector",
      "PROVIDER_PRESETS",
      "WORKSPACE_PACKAGE",
      "createReadOnlyImapClient",
      "toHealthCode",
    ]);
  });
});

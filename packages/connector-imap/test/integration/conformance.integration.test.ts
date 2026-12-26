import { once } from "node:events";
import net from "node:net";
import process from "node:process";
import type { MailConnector } from "@inboxrove/connector-contract";
import {
  findForbiddenImapCommands,
  runConformance,
  type ConformanceHarness,
} from "@inboxrove/connector-contract/testing";
import { describe, expect, it } from "vitest";
import { DEV_SEED_ACCOUNTS } from "../../../test-kit/src/index.js";
import { ConnectionLimiter, DestinationPolicy, ImapConnector } from "../../src/index.js";

const mailHost = process.env.GREENMAIL_HOST ?? "127.0.0.1";
const mailPort = Number(process.env.GREENMAIL_IMAP_PORT ?? "3143");

/** Stands between the connector and the mail server. It records the commands, or is silent. */
async function startProxy() {
  const trace: string[] = [];
  const sockets = new Set<net.Socket>();
  let isSilent = false;
  const server = net.createServer((client) => {
    const upstream = net.connect(mailPort, mailHost);
    for (const socket of [client, upstream]) {
      sockets.add(socket);
      socket.on("error", () => socket.destroy());
    }
    client.on("close", () => upstream.destroy());
    upstream.on("close", () => client.destroy());
    client.on("data", (chunk) => {
      for (const line of chunk.toString("latin1").split("\r\n")) {
        const command = line.replace(/^\S+ /, "");
        // The server needs the password in this line, so the record leaves it out.
        if (command) trace.push(command.startsWith("LOGIN ") ? "LOGIN" : command);
      }
      if (!isSilent) upstream.write(chunk);
    });
    upstream.on("data", (chunk) => {
      if (!isSilent) client.write(chunk);
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return {
    trace,
    port: (server.address() as net.AddressInfo).port,
    setSilent: (silent: boolean) => {
      isSilent = silent;
    },
    close: async () => {
      for (const socket of sockets) socket.destroy();
      server.close();
      await once(server, "close");
    },
  };
}

const notReady = async (): Promise<never> => {
  throw new Error("The sync methods of the IMAP connector are not ready yet.");
};

const harness: ConformanceHarness = {
  findForbidden: findForbiddenImapCommands,
  openMailbox: async () => {
    const account = DEV_SEED_ACCOUNTS[0];
    if (!account) throw new Error("The test kit has no seed account");
    const proxy = await startProxy();
    const limiter = new ConnectionLimiter();
    const destinations = new DestinationPolicy({
      allowedHosts: ["127.0.0.1"],
      allowLoopbackForTests: true,
    });
    return {
      secret: account.password,
      connect: (password = account.password): MailConnector => {
        const connector = new ImapConnector({
          accountId: "account-1",
          host: "127.0.0.1",
          port: proxy.port,
          user: account.imapUser,
          password,
          security: "plaintext-for-tests",
          timeoutMs: 1_000,
          maxConnections: 2,
          limiter,
          destinations,
        });
        return Object.assign(connector, { beginBaseline: notReady, readPage: notReady });
      },
      deliver: notReady,
      setUnread: notReady,
      remove: notReady,
      startNewEpoch: notReady,
      setSilent: async (silent) => proxy.setSilent(silent),
      trace: () => proxy.trace,
      close: proxy.close,
    };
  },
};

describe("ImapConnector with the test mail server", () => {
  it("passes the conformance suite for connections", async () => {
    const { passed, failures } = await runConformance(harness, ["connection"]);
    expect(failures).toEqual([]);
    expect(passed).toHaveLength(5);
  });
});

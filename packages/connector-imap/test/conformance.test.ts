import {
  findForbiddenImapCommands,
  runConformance,
  type ConformanceHarness,
} from "@inboxrove/connector-contract/testing";
import { describe, expect, it } from "vitest";
import { ImapTestServer } from "../../test-kit/src/index.js";
import { ConnectionLimiter, DestinationPolicy, ImapConnector } from "../src/index.js";

const USER = "owner@example.test";
const PASSWORD = "fake-conformance-password";

const harnessFor = (condstore: boolean): ConformanceHarness => ({
  findForbidden: findForbiddenImapCommands,
  openMailbox: async () => {
    const server = await ImapTestServer.start({ user: USER, password: PASSWORD, condstore });
    const connectors: ImapConnector[] = [];
    return {
      secret: PASSWORD,
      connect: (password = PASSWORD) => {
        const connector = new ImapConnector({
          accountId: "account-1",
          host: "127.0.0.1",
          port: server.port,
          user: USER,
          password,
          security: "plaintext-for-tests",
          timeoutMs: 500,
          maxConnections: 1,
          // The suite does not close each connector, so they do not share a limiter.
          limiter: new ConnectionLimiter(),
          destinations: new DestinationPolicy({
            allowedHosts: ["127.0.0.1"],
            allowLoopbackForTests: true,
          }),
        });
        connectors.push(connector);
        return connector;
      },
      deliver: async (mails) => server.deliver(mails).map(String),
      setUnread: async (key, unread) => server.setUnread(Number(key), unread),
      remove: async (key) => server.remove(Number(key)),
      startNewEpoch: async () => server.startNewEpoch(),
      setSilent: async (silent) => {
        server.silent = silent;
      },
      trace: () => server.trace,
      close: async () => {
        for (const connector of connectors) await connector.closeOrCancel();
        await server.close();
      },
    };
  },
});

describe("ImapConnector with the conformance suite", () => {
  it.each([
    ["without CONDSTORE", false],
    ["with CONDSTORE", true],
  ])("passes all checks %s", async (_name, condstore) => {
    const { passed, failures } = await runConformance(harnessFor(condstore));
    expect(failures).toEqual([]);
    expect(passed).toHaveLength(20);
  });
});

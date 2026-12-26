import type { ConnectionTestResult } from "@inboxrove/connector-contract";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ConnectionLimiter,
  DestinationPolicy,
  ImapConnector,
  type DestinationPolicyOptions,
  type ImapConnectorOptions,
} from "../src/index.js";
import { startFaultServer, type FaultServerOptions } from "./fault-server.js";
import { makeSelfSignedCertificate } from "./self-signed.js";

const HOST = "mail.example.test";
const USER = "private-user@example.test";
const PASSWORD = "fake-connector-password";
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

async function startServer(options?: FaultServerOptions) {
  const server = await startFaultServer(options);
  cleanups.push(server.close);
  return server;
}

function connectorFor(
  port: number,
  options: Partial<ImapConnectorOptions> = {},
  policy: DestinationPolicyOptions = {},
): ImapConnector {
  return new ImapConnector({
    accountId: "account-1",
    host: HOST,
    port,
    user: USER,
    password: PASSWORD,
    security: "plaintext-for-tests",
    timeoutMs: 400,
    maxConnections: 2,
    limiter: new ConnectionLimiter(),
    destinations: new DestinationPolicy({
      allowedHosts: [HOST],
      allowLoopbackForTests: true,
      resolve: async () => [{ address: "127.0.0.1", family: 4 }],
      ...policy,
    }),
    ...options,
  });
}

const unavailable = (code: string) => ({ status: "unavailable", code });
const AUTH_FAILED = { status: "authRequired", code: "auth_failed" };

describe("ImapConnector.testConnection", () => {
  it("signs in, opens the Inbox read-only, and signs out", async () => {
    const server = await startServer();
    expect(await connectorFor(server.port).testConnection()).toEqual({ status: "supported" });
    expect(server.lines).toContain("EXAMINE INBOX");
    expect(server.lines.at(-1)).toBe("LOGOUT");
    await vi.waitFor(() => expect(server.openConnections()).toBe(0));
  });

  const cases: [string, FaultServerOptions, object][] = [
    [
      "a wrong password",
      { answers: { LOGIN: `NO [AUTHENTICATIONFAILED] Wrong password for ${USER}` } },
      AUTH_FAILED,
    ],
    ["a wrong password without a code", { answers: { LOGIN: "NO LOGIN failed" } }, AUTH_FAILED],
    [
      "an account that needs an app password",
      { answers: { LOGIN: "NO [ALERT] Application-specific password required (Failure)" } },
      AUTH_FAILED,
    ],
    [
      "too many connections at the sign-in",
      { answers: { LOGIN: "NO [ALERT] Too many simultaneous connections. (Failure)" } },
      unavailable("rate_limited"),
    ],
    [
      "a limit code at the sign-in",
      { answers: { LOGIN: "NO [LIMIT] LOGIN Rate limit hit" } },
      unavailable("rate_limited"),
    ],
    [
      "too much data",
      { answers: { EXAMINE: "NO Account exceeded command or bandwidth limits." } },
      unavailable("rate_limited"),
    ],
    [
      "too many connections at the start",
      { greeting: "* BYE Too many connections from your address\r\n" },
      unavailable("rate_limited"),
    ],
    [
      "a mail server with a short problem",
      { answers: { LOGIN: "NO [UNAVAILABLE] Try again later" } },
      unavailable("unavailable"),
    ],
    [
      "an Inbox that does not open",
      { answers: { EXAMINE: "NO failed" } },
      unavailable("unavailable"),
    ],
    ["a closed connection", { closeAt: "LOGIN" }, unavailable("unavailable")],
    ["a server that says nothing", { silentFor: ["GREETING"] }, unavailable("timeout")],
    ["a server that stops at the sign-in", { silentFor: ["LOGIN"] }, unavailable("timeout")],
    ["a server that stops later", { silentFor: ["EXAMINE"] }, unavailable("timeout")],
    [
      "a server that permits no password",
      { capabilities: "LOGINDISABLED" },
      unavailable("unsupported"),
    ],
  ];

  it.each(cases)("reports %s", async (_name, faults, expected) => {
    const server = await startServer(faults);
    const result: ConnectionTestResult = await connectorFor(server.port).testConnection();
    expect(result).toEqual(expected);
    expect(JSON.stringify(result)).not.toMatch(/private-user|fake-connector|127\.0\.0\.1/);
    await vi.waitFor(() => expect(server.openConnections()).toBe(0));
  });

  it("does not wait for a server that never answers the sign-out", async () => {
    const server = await startServer({ silentFor: ["LOGOUT"] });
    expect(await connectorFor(server.port).testConnection()).toEqual({ status: "supported" });
    await vi.waitFor(() => expect(server.openConnections()).toBe(0));
  });

  it("reports a closed port", async () => {
    const server = await startFaultServer();
    await server.close();
    expect(await connectorFor(server.port).testConnection()).toEqual(unavailable("unavailable"));
  });

  it("reports a certificate that is not trusted, and a server without TLS", async () => {
    const selfSigned = await startServer({ certificate: makeSelfSignedCertificate(HOST) });
    const plain = await startServer();
    for (const { port } of [selfSigned, plain]) {
      const connector = connectorFor(port, { security: "tls" });
      expect(await connector.testConnection()).toEqual(unavailable("tls_failed"));
    }
  });

  it.each(["ENOTFOUND", "EAI_AGAIN"])("reports a DNS failure with %s", async (code) => {
    const resolve = async () => Promise.reject(Object.assign(new Error(HOST), { code }));
    expect(await connectorFor(1, {}, { resolve }).testConnection()).toEqual(
      unavailable("dns_failed"),
    );
  });

  it("reports a DNS server that does not answer", async () => {
    const resolve = () => new Promise<never>(() => undefined);
    expect(await connectorFor(1, {}, { resolve }).testConnection()).toEqual(unavailable("timeout"));
  });

  it("reports a mail server that is not permitted", async () => {
    const connector = connectorFor(1, {}, { allowLoopbackForTests: false });
    expect(await connector.testConnection()).toEqual(unavailable("unsupported"));
    const unknownHost = connectorFor(1, { host: "other.example.test" });
    expect(await unknownHost.testConnection()).toEqual(unavailable("unsupported"));
  });

  it("uses no more connections than the limit of the account", async () => {
    const server = await startServer();
    const limiter = new ConnectionLimiter();
    let highest = 0;
    const timer = setInterval(() => (highest = Math.max(highest, server.openConnections())), 1);
    const results = await Promise.all(
      Array.from({ length: 6 }, () =>
        connectorFor(server.port, { limiter, timeoutMs: 5_000 }).testConnection(),
      ),
    );
    clearInterval(timer);
    expect(results.every(({ status }) => status === "supported")).toBe(true);
    expect(highest).toBeLessThanOrEqual(2);
  });
});

describe("ImapConnector.closeOrCancel", () => {
  it("stops an active test and closes the connection", async () => {
    const server = await startServer({ silentFor: ["LOGIN"] });
    const connector = connectorFor(server.port, { timeoutMs: 60_000 });
    const result = connector.testConnection();
    await vi.waitFor(() => expect(server.lines.join()).toContain("LOGIN"));
    await connector.closeOrCancel();
    expect(await result).toEqual(unavailable("unavailable"));
    await vi.waitFor(() => expect(server.openConnections()).toBe(0));
  });

  it("stops a test that waits for a free connection", async () => {
    const server = await startServer({ silentFor: ["LOGIN"] });
    const limiter = new ConnectionLimiter();
    const options = { limiter, maxConnections: 1, timeoutMs: 60_000 };
    const first = connectorFor(server.port, options);
    const second = connectorFor(server.port, options);
    const firstResult = first.testConnection();
    const secondResult = second.testConnection();
    await second.closeOrCancel();
    expect(await secondResult).toEqual(unavailable("unavailable"));
    await first.closeOrCancel();
    await firstResult;
  });

  it("permits a new test after a cancel", async () => {
    const server = await startServer();
    const connector = connectorFor(server.port);
    await connector.closeOrCancel();
    expect(await connector.testConnection()).toEqual({ status: "supported" });
  });
});

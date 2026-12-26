import { once } from "node:events";
import net from "node:net";
import tls from "node:tls";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  DestinationError,
  DestinationPolicy,
  createReadOnlyImapClient,
  type DestinationPolicyOptions,
} from "../src/index.js";
import { makeSelfSignedCertificate } from "./self-signed.js";

const HOST = "mail.example.test";
const cleanups: (() => Promise<void>)[] = [];

afterEach(async () => {
  vi.unstubAllEnvs();
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

/** Counts the connections, and records what a client sends. */
async function startServer(certificate?: { key: string; cert: string }) {
  const seen = { connections: 0, text: "" };
  const accept = (socket: net.Socket): void => {
    socket.on("error", () => socket.destroy());
    socket.on("data", (chunk) => (seen.text += chunk.toString("latin1")));
    socket.write("* OK ready\r\n");
  };
  const server = certificate ? tls.createServer(certificate, accept) : net.createServer(accept);
  const sockets = new Set<net.Socket>();
  server.on("connection", (socket: net.Socket) => {
    seen.connections += 1;
    sockets.add(socket);
    socket.on("error", () => socket.destroy());
  });
  server.on("tlsClientError", () => undefined);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  cleanups.push(async () => {
    for (const socket of sockets) socket.destroy();
    server.close();
    await once(server, "close");
  });
  return { seen, port: (server.address() as net.AddressInfo).port };
}

const clientFor = (
  host: string,
  port: number,
  policy: DestinationPolicyOptions,
  security: "tls" | "plaintext-for-tests" = "plaintext-for-tests",
) =>
  createReadOnlyImapClient({
    host,
    port,
    user: "alice",
    password: "fake-destination-password",
    security,
    timeoutMs: 1_000,
    destinations: new DestinationPolicy(policy),
  });

const toLocalServer = async () => [{ address: "127.0.0.1", family: 4 }];

describe("Destination policy of the IMAP client", () => {
  it("opens no connection to a host that is not permitted", async () => {
    const { seen, port } = await startServer();
    const client = clientFor("127.0.0.1", port, { allowLoopbackForTests: true });
    await expect(client.connect()).rejects.toThrow(DestinationError);
    expect(seen.connections).toBe(0);
  });

  it.each(["tls", "plaintext-for-tests"] as const)(
    "opens no connection when a permitted name resolves to a blocked address (%s)",
    async (security) => {
      const { seen, port } = await startServer();
      const policy = { allowedHosts: [HOST], resolve: toLocalServer };
      await expect(clientFor(HOST, port, policy, security).connect()).rejects.toThrow(
        DestinationError,
      );
      expect(seen.connections).toBe(0);
    },
  );

  it("opens no connection to a blocked address that is a permitted host", async () => {
    const { seen, port } = await startServer();
    const client = clientFor("127.0.0.1", port, { allowedHosts: ["127.0.0.1"] });
    await expect(client.connect()).rejects.toThrow(DestinationError);
    expect(seen.connections).toBe(0);
  });

  it("sends nothing if the connected address is not the checked one", async () => {
    const { seen, port } = await startServer();
    const policy = new DestinationPolicy({ allowedHosts: [HOST] });
    // This simulates a library version that ignores the checked DNS answer.
    Object.defineProperty(policy, "lookup", {
      value: (_host: string, _options: object, done: (...values: unknown[]) => void) =>
        done(null, [{ address: "127.0.0.1", family: 4 }]),
    });
    const client = createReadOnlyImapClient({
      host: HOST,
      port,
      user: "alice",
      password: "fake-destination-password",
      security: "plaintext-for-tests",
      timeoutMs: 1_000,
      destinations: policy,
    });
    await expect(client.connect()).rejects.toThrow();
    expect(seen).toEqual({ connections: 1, text: "" });
    expect(client.trace).toEqual([]);
  });

  it("refuses a self-signed certificate, also when Node.js is set to accept it", async () => {
    vi.stubEnv("NODE_TLS_REJECT_UNAUTHORIZED", "0");
    const { seen, port } = await startServer(makeSelfSignedCertificate(HOST));
    const policy = { allowedHosts: [HOST], allowLoopbackForTests: true, resolve: toLocalServer };
    await expect(clientFor(HOST, port, policy, "tls").connect()).rejects.toMatchObject({
      code: "DEPTH_ZERO_SELF_SIGNED_CERT",
    });
    expect(seen.text).toBe("");
  });
});

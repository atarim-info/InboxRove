import { once } from "node:events";
import { createServer, type IncomingHttpHeaders, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DestinationPolicy } from "../../connector-imap/src/index.js";
import { NtfyNotifier, alertText, type Alert, type NtfyOptions } from "../src/index.js";

const TOKEN = "tk_fake_token";
const ALERT: Alert = { type: "new_mail", accountCount: 1, messageCount: 2 };

describe("Alert text", () => {
  it.each([
    [ALERT, "2 new messages in 1 account"],
    [{ type: "new_mail", accountCount: 2, messageCount: 1 }, "1 new message in 2 accounts"],
    [
      { type: "accounts_stopped", accountCount: 1 },
      "InboxRove cannot check 1 account. Open InboxRove to see why.",
    ],
    [{ type: "accounts_recovered", accountCount: 3 }, "InboxRove checks 3 accounts again."],
  ] as const)("is generic: %o", (alert, text) => expect(alertText(alert)).toBe(text));

  it("refuses a value that is not a number", () => {
    const alert = { ...ALERT, messageCount: "Invoice from ann@example.test" } as never;
    expect(() => alertText(alert)).toThrow(RangeError);
  });
});

describe("NtfyNotifier", () => {
  let server: Server;
  let received: { url: string; method: string; headers: IncomingHttpHeaders; body: string }[];
  let status: number;
  let isSilent: boolean;

  const notifier = (fields: Partial<NtfyOptions> = {}) =>
    new NtfyNotifier({
      url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
      topic: "inboxrove-test",
      token: TOKEN,
      timeoutMs: 1_000,
      destinations: new DestinationPolicy({
        allowedHosts: ["127.0.0.1", "ntfy.example.test"],
        allowLoopbackForTests: true,
        resolve: async () => [{ address: "127.0.0.1", family: 4 }],
      }),
      ...fields,
    });

  beforeEach(async () => {
    received = [];
    status = 200;
    isSilent = false;
    server = createServer((request, response) => {
      let body = "";
      request.on("data", (chunk) => (body += String(chunk)));
      request.on("end", () => {
        const { url = "", method = "", headers } = request;
        received.push({ url, method, headers, body });
        if (!isSilent) response.writeHead(status, { location: "/other" }).end("{}");
      });
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
  });
  afterEach(async () => {
    server.closeAllConnections();
    server.close();
    await once(server, "close");
  });

  it("sends only the generic text, with the token", async () => {
    await notifier().send(ALERT);
    expect(received).toEqual([
      expect.objectContaining({
        url: "/inboxrove-test",
        method: "POST",
        body: "2 new messages in 1 account",
      }),
    ]);
    expect(received[0]?.headers).toMatchObject({
      title: "InboxRove",
      authorization: `Bearer ${TOKEN}`,
    });
  });

  it("uses the address that the destination policy checked", async () => {
    const { port } = server.address() as AddressInfo;
    await notifier({ url: `http://ntfy.example.test:${port}/base/` }).send(ALERT);
    expect(received[0]?.url).toBe("/base/inboxrove-test");
  });

  it.each([
    ["a host that is not permitted", { allowedHosts: [], allowLoopbackForTests: true }],
    ["an address that is not permitted", { allowedHosts: ["127.0.0.1"] }],
  ])("does not connect to %s", async (_name, policy) => {
    const destinations = new DestinationPolicy(policy);
    await expect(notifier({ destinations }).send(ALERT)).rejects.toThrow("may not connect");
    expect(received).toEqual([]);
  });

  it("does not connect when the name has a private address", async () => {
    const { port } = server.address() as AddressInfo;
    const destinations = new DestinationPolicy({
      allowedHosts: ["ntfy.example.test"],
      resolve: async () => [{ address: "127.0.0.1", family: 4 }],
    });
    const url = `http://ntfy.example.test:${port}`;
    await expect(notifier({ url, destinations }).send(ALERT)).rejects.toThrow("no answer");
    expect(received).toEqual([]);
  });

  it.each([302, 401, 429, 500])("reports the status %d and sends nothing more", async (code) => {
    status = code;
    await expect(notifier().send(ALERT)).rejects.toThrow(`status ${code}`);
    expect(received).toHaveLength(1);
  });

  it("stops after the time limit, and its error has no secret", async () => {
    isSilent = true;
    const error: unknown = await notifier({ timeoutMs: 100 })
      .send(ALERT)
      .catch((reason: unknown) => reason);
    expect(error).toMatchObject({ name: "NotifyError" });
    expect(JSON.stringify(error) + String(error)).not.toMatch(/tk_|127\.0|inboxrove-test/);
  });
});

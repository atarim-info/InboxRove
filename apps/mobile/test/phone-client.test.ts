import { createHash, generateKeyPairSync, randomBytes, sign, verify } from "node:crypto";
import { deviceSigningText } from "@inboxrove/core/device";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPhoneClient } from "../src/api/phone-client";

const SERVER_TIME = Date.parse("2027-01-01T12:00:00.000Z");
const ID = "8e1b0c9a-4b7e-4c55-8a4e-6f1f5a1d0c01";
const keys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const phone = {
  sign: async (text: string) =>
    sign("sha256", Buffer.from(text), keys.privateKey).toString("base64url"),
  sha256: async (text: string) => createHash("sha256").update(text).digest("base64url"),
  randomText: async () => randomBytes(18).toString("base64url"),
};
const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { date: new Date(SERVER_TIME).toUTCString() },
  });
const refused = () =>
  json(401, { code: "unauthenticated", message: "Text", retryable: false, requestId: "r" });

let requests: { url: string; init: RequestInit; headers: Headers }[];
let answer: (headers: Headers) => Response | Promise<Response>;
let onBlocked: ReturnType<typeof vi.fn<() => void>>;

const client = (phoneTime = SERVER_TIME) =>
  createPhoneClient({
    connection: { url: "https://phone.example.test", deviceId: ID },
    phone,
    onBlocked,
    now: () => phoneTime,
    fetch: async (input, init = {}) => {
      const headers = new Headers(init.headers);
      requests.push({ url: String(input), init, headers });
      return answer(headers);
    },
  });

beforeEach(() => {
  requests = [];
  answer = () => json(200, {});
  onBlocked = vi.fn();
});

describe("The client of the phone", () => {
  it("signs the method, the exact address and the body", async () => {
    await client().request("listMessages", { query: { q: "two words & 'more'", limit: 5 } });
    await client().request("updateMessage", { params: { id: ID }, body: { isImportant: true } });
    expect(requests).toHaveLength(2);
    for (const { url, init, headers } of requests) {
      const value = (name: string) => headers.get(`x-device-${name}`) ?? "";
      const text = deviceSigningText({
        method: init.method ?? "",
        url: url.replace("https://phone.example.test", ""),
        deviceId: ID,
        time: String(SERVER_TIME),
        nonce: value("nonce"),
        bodyHash: value("body-hash"),
      });
      const signature = Buffer.from(value("signature"), "base64url");
      expect(verify("sha256", Buffer.from(text), keys.publicKey, signature)).toBe(true);
      expect(value("body-hash")).toBe(await phone.sha256(String(init.body ?? "")));
    }
    expect(requests[1]?.headers.get("content-type")).toBe("application/json");
  });

  it("corrects a wrong clock of the phone one time, and keeps the difference", async () => {
    answer = (headers) =>
      Math.abs(Number(headers.get("x-device-time")) - SERVER_TIME) < 120_000
        ? json(200, { accounts: [] })
        : refused();
    const api = client(SERVER_TIME + 3_600_000);
    expect(await api.request("listAccounts")).toEqual({ accounts: [] });
    expect(requests).toHaveLength(2);
    expect(requests[0]?.headers.get("x-device-nonce")).not.toBe(
      requests[1]?.headers.get("x-device-nonce"),
    );
    await api.request("listAccounts");
    expect(requests).toHaveLength(3);
    expect(onBlocked).not.toHaveBeenCalled();
  });

  it("tells that the phone is blocked, and does not repeat the request", async () => {
    answer = refused;
    await expect(client().request("listAccounts")).rejects.toMatchObject({
      code: "unauthenticated",
    });
    expect(requests).toHaveLength(1);
    expect(onBlocked).toHaveBeenCalledOnce();
  });

  it("keeps the connection when the server does not answer", async () => {
    answer = () => Promise.reject(new TypeError("Network request failed"));
    await expect(client().request("listAccounts")).rejects.toMatchObject({
      code: "network_error",
    });
    answer = () => new Response("Bad gateway", { status: 502 });
    await expect(client().request("listAccounts")).rejects.toMatchObject({
      code: "invalid_response",
    });
    expect(onBlocked).not.toHaveBeenCalled();
  });
});

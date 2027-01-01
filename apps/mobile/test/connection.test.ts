import { describe, expect, it, vi } from "vitest";
import {
  connect,
  forgetConnection,
  readConnection,
  readPairingCode,
} from "../src/connection/connection";
import type { Phone } from "../src/phone";

const CODE = { url: "https://phone.example.test", code: "one-time-code" };

function fakePhone() {
  let saved: string | null = null;
  return {
    createKey: vi.fn(async () => "public-key"),
    deleteKey: vi.fn(async () => undefined),
    readConnection: async () => saved,
    saveConnection: async (value: string | null) => {
      saved = value;
    },
  } as unknown as Phone;
}

describe("readPairingCode", () => {
  it("reads the code of the web page", () => {
    expect(readPairingCode(JSON.stringify({ v: 1, ...CODE }))).toEqual(CODE);
  });

  it.each([
    "https://phone.example.test",
    "null",
    JSON.stringify({ v: 2, ...CODE }),
    JSON.stringify({ v: 1, url: CODE.url }),
    JSON.stringify({ v: 1, ...CODE, url: "http://phone.example.test" }),
    JSON.stringify({ v: 1, ...CODE, url: "https://phone.example.test/path" }),
    JSON.stringify({ v: 1, ...CODE, url: "https://user@phone.example.test" }),
  ])("refuses %s", (text) => {
    expect(readPairingCode(text)).toBeNull();
  });
});

describe("The connection", () => {
  it("is kept until the phone disconnects, and the secret key goes too", async () => {
    const phone = fakePhone();
    const fetchFunction = vi.fn<typeof fetch>(
      async () => new Response(JSON.stringify({ id: "device-1" }), { status: 201 }),
    );
    expect(await readConnection(phone)).toBeNull();
    await connect(phone, CODE, "My phone", fetchFunction);
    const body = String(fetchFunction.mock.calls[0]?.[1]?.body);
    expect(JSON.parse(body)).toEqual({
      code: CODE.code,
      name: "My phone",
      publicKey: "public-key",
    });
    expect(await readConnection(phone)).toEqual({ url: CODE.url, deviceId: "device-1" });

    await forgetConnection(phone);
    expect(await readConnection(phone)).toBeNull();
    expect(phone.deleteKey).toHaveBeenCalledOnce();
  });

  it("saves nothing when the server refuses the code", async () => {
    const phone = fakePhone();
    const refused = { code: "invalid_pairing_code", message: "", retryable: false, requestId: "r" };
    const fetchFunction = async () => new Response(JSON.stringify(refused), { status: 401 });
    await expect(connect(phone, CODE, "My phone", fetchFunction)).rejects.toMatchObject({
      code: "invalid_pairing_code",
    });
    expect(await readConnection(phone)).toBeNull();
  });
});

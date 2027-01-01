// @vitest-environment happy-dom
import type { Device } from "@inboxrove/api-types";
import { act, cleanup, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App.js";

const START = new Date("2027-01-01T12:00:00.000Z");
const at = (minutes: number) => new Date(START.getTime() + minutes * 60_000).toISOString();
const phone = (id: string, name: string): Device => ({
  id,
  name,
  createdAt: at(0),
  lastSeenAt: at(0),
  expiresAt: at(90 * 24 * 60),
});

let devices: Device[];
let changes: string[];
let isConfigured: boolean;

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

const fakeFetch: typeof fetch = async (input, init) => {
  const url = String(input);
  const method = init?.method ?? "GET";
  if (method === "GET") {
    if (url === "/api/auth/devices") return json(200, { devices });
    if (url.startsWith("/api/messages")) {
      return json(200, { messages: [], nextCursor: null, accounts: [] });
    }
    return json(200, { ownerId: "o", expiresAt: at(60), csrfToken: "token" });
  }
  changes.push(`${method} ${url}`);
  if (method === "DELETE") {
    devices = devices.filter(({ id }) => !url.endsWith(id));
    return new Response(null, { status: 204 });
  }
  return isConfigured
    ? json(201, { url: "https://phone.example.test", code: `c${changes.length}`, expiresAt: at(5) })
    : json(400, {
        code: "phone_not_configured",
        message: "Safe text",
        retryable: false,
        requestId: "r",
      });
};

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const click = async (name: string) => {
  screen.getByRole("button", { name }).click();
  await wait(0);
};
const qrCode = () => screen.queryByRole("img", { name: "QR code for your phone" });

beforeEach(async () => {
  vi.useFakeTimers({ now: START });
  devices = [phone("p1", "Old phone")];
  changes = [];
  isConfigured = true;
  render(
    <MemoryRouter initialEntries={["/phones"]}>
      <App fetch={fakeFetch} />
    </MemoryRouter>,
  );
  await wait(0);
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("Phones page", () => {
  it("shows a QR code, and tells when the phone is connected", async () => {
    await click("Connect a phone");
    expect(qrCode()).not.toBeNull();
    expect(document.body.textContent).not.toContain("c1");

    await wait(6_000);
    expect(qrCode()).not.toBeNull();
    devices = [phone("p2", "New phone"), ...devices];
    await wait(3_000);
    expect(qrCode()).toBeNull();
    expect(screen.getByText('"New phone" is connected.')).toBeDefined();
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
  });

  it("hides a code that is too old, and makes a new one", async () => {
    await click("Connect a phone");
    await wait(5 * 60_000);
    expect(qrCode()).toBeNull();
    expect(screen.getByText(/too old/)).toBeDefined();
    await click("Make a new code");
    expect(changes).toEqual(["POST /api/auth/pairing-codes", "POST /api/auth/pairing-codes"]);
  });

  it("explains a missing address for phones", async () => {
    isConfigured = false;
    await click("Connect a phone");
    expect(screen.getByRole("alert").textContent).toContain("PHONE_URL");
    expect(qrCode()).toBeNull();
  });

  it("blocks a phone only after a second question", async () => {
    await click("Block Old phone");
    await click("Keep the phone");
    expect(changes).toEqual([]);
    await click("Block Old phone");
    await click("Yes, block");
    expect(changes).toEqual(["DELETE /api/auth/devices/p1"]);
    expect(screen.getByText("There are no phones yet.")).toBeDefined();
  });
});

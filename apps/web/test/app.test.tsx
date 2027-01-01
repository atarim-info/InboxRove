// @vitest-environment happy-dom
import type { Account } from "@inboxrove/api-types";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../src/App.js";
import { versionText } from "../src/version.js";

const account: Account = {
  id: "account-1",
  label: "<b>Work</b> mail",
  connectorKind: "imap",
  username: "work@example.test",
  lifecycleState: "active",
  generation: 1,
  health: { status: "healthy", code: null, isStale: false },
  lastSuccessAt: "2026-12-26T10:00:00.000Z",
  nextDueAt: null,
  coverage: { days: 30, maxMessages: 1000, isTruncated: false },
  capabilities: { hasSnippet: true, hasExternalUrl: false, canUseGoogleSignIn: false },
};

let isSignedIn: boolean;
let accountsAnswer: () => Response;
let calls: string[];

const json = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status });
const errorAnswer = (status: number, code: string): Response =>
  json(status, { code, message: "Safe text", retryable: false, requestId: "request-1" });

const fakeFetch: typeof fetch = async (input, init) => {
  const call = `${init?.method ?? "GET"} ${String(input)}`;
  calls.push(call);
  if (call === "POST /api/auth/login") {
    if (!String(init?.body).includes("right-password")) {
      return errorAnswer(401, "invalid_credentials");
    }
    isSignedIn = true;
  }
  if (!isSignedIn) return errorAnswer(401, "unauthenticated");
  if (call === "POST /api/auth/logout") {
    isSignedIn = false;
    return new Response(null, { status: 204 });
  }
  if (call === "GET /api/accounts") return accountsAnswer();
  if (call.startsWith("GET /api/messages")) {
    return json(200, { messages: [], nextCursor: null, accounts: [] });
  }
  return json(200, {
    ownerId: "owner",
    expiresAt: "2026-12-31T00:00:00.000Z",
    csrfToken: "example-csrf-token",
  });
};

const open = (path = "/") =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <App fetch={fakeFetch} />
    </MemoryRouter>,
  );

const signIn = async (password: string) => {
  await userEvent.type(await screen.findByLabelText("Password"), password);
  await userEvent.click(screen.getByRole("button", { name: "Sign in" }));
};

beforeEach(() => {
  isSignedIn = true;
  accountsAnswer = () => json(200, { accounts: [account] });
  calls = [];
});
afterEach(cleanup);

describe("App", () => {
  it("shows the login page to a visitor and the mailboxes after the login", async () => {
    isSignedIn = false;
    open();
    await signIn("right-password");

    expect(await screen.findByRole("navigation", { name: "Mailboxes" })).toBeDefined();
    expect(screen.queryByLabelText("Password")).toBeNull();
  });

  it("keeps the login page and clears the password after a wrong password", async () => {
    isSignedIn = false;
    open();
    await signIn("bad-password");

    expect((await screen.findByRole("alert")).textContent).toContain("password is not correct");
    expect((screen.getByLabelText("Password") as HTMLInputElement).value).toBe("");
  });

  it("does not show the login page to an owner who is signed in", async () => {
    open("/login");

    expect(await screen.findByRole("navigation", { name: "Mailboxes" })).toBeDefined();
  });

  it("shows the account name as plain text and its state as words", async () => {
    open();

    expect(await screen.findByText("<b>Work</b> mail")).toBeDefined();
    expect(screen.getByText(/IMAP · OK/)).toBeDefined();
  });

  it("removes the mail data and shows the login page when the session ends", async () => {
    open();
    await screen.findByText("<b>Work</b> mail");
    isSignedIn = false;
    await userEvent.click(screen.getByRole("button", { name: "Check mail" }));

    expect(await screen.findByLabelText("Password")).toBeDefined();
    expect(screen.queryByText("<b>Work</b> mail")).toBeNull();
  });

  it("shows the version below the name", async () => {
    open("/accounts");
    expect((await screen.findByText(/^\d+\.\d+\.\d+/)).textContent).toMatch(/^Version \d/);
  });

  it.each([
    ["3f315ac", "1.2.3 · 3f315ac"],
    ["3f315acc5b07aedff12ba6f46ff9fcc87cc353a6", "1.2.3 · 3f315ac"],
    [undefined, "1.2.3"],
    ["", "1.2.3"],
    ["<b>main</b>", "1.2.3"],
  ])("makes the version text for the commit %j", (commit, text) => {
    expect(versionText("1.2.3", commit)).toBe(text);
  });

  it("signs out", async () => {
    open();
    await userEvent.click(await screen.findByRole("button", { name: "Sign out" }));

    expect(await screen.findByLabelText("Password")).toBeDefined();
    expect(calls).toContain("POST /api/auth/logout");
  });

  it("keeps the last accounts and tells the owner when a refresh fails", async () => {
    open();
    await screen.findByText("<b>Work</b> mail");
    accountsAnswer = () => errorAnswer(503, "service_unavailable");
    await userEvent.click(screen.getByRole("button", { name: "Check mail" }));

    expect((await screen.findByRole("alert")).textContent).toContain("not available");
    expect(screen.getByText("<b>Work</b> mail")).toBeDefined();
  });

  it("offers a new attempt when the server does not answer at the start", async () => {
    let isDown = true;
    render(
      <MemoryRouter>
        <App
          fetch={async (input, init) => {
            if (isDown) throw new TypeError("fetch failed");
            return fakeFetch(input, init);
          }}
        />
      </MemoryRouter>,
    );
    const retry = await screen.findByRole("button", { name: "Try again" });
    isDown = false;
    await userEvent.click(retry);

    await waitFor(() => expect(screen.getByText("<b>Work</b> mail")).toBeDefined());
  });

  it("shows a page for an address that does not exist", async () => {
    open("/unknown");

    expect(await screen.findByRole("heading", { name: "Page not found" })).toBeDefined();
  });
});

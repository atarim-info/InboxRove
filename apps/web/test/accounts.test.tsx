// @vitest-environment happy-dom
import type { Account, HealthCode } from "@inboxrove/api-types";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { describeAccount } from "../src/accounts/account-state.js";
import { App } from "../src/App.js";

const FUTURE = new Date(Date.now() + 300_000).toISOString();
const account: Account = {
  id: "account-1",
  label: "Work",
  connectorKind: "imap",
  username: "work@example.test",
  lifecycleState: "active",
  generation: 4,
  health: { status: "healthy", code: null, isStale: false },
  lastSuccessAt: "2026-12-26T10:00:00.000Z",
  nextDueAt: FUTURE,
  coverage: { days: 30, maxMessages: 1000, isTruncated: false },
  capabilities: { hasSnippet: true, hasExternalUrl: false, canUseGoogleSignIn: false },
};

let accounts: Account[];
let calls: { readonly call: string; readonly body: unknown }[];
let answer: ((call: string) => Response | undefined) | undefined;

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const refuse = (status: number, code: string) =>
  json(status, { code, message: "Safe text", retryable: false, requestId: "request-1" });

const fakeFetch: typeof fetch = async (input, init) => {
  const call = `${init?.method ?? "GET"} ${String(input)}`;
  const body: unknown = init?.body ? JSON.parse(String(init.body)) : undefined;
  if (call.startsWith("GET /api/messages")) {
    return json(200, { messages: [], nextCursor: null, accounts: [] });
  }
  if (call.startsWith("GET")) {
    return call === "GET /api/accounts"
      ? json(200, { accounts })
      : json(200, { ownerId: "o", expiresAt: FUTURE, csrfToken: "token" });
  }
  calls.push({ call, body });
  const special = answer?.(call);
  if (special) return special;
  if (call.startsWith("DELETE")) {
    accounts = [];
    return new Response(null, { status: 204 });
  }
  if (call.endsWith("/refresh")) return json(202, { status: "scheduled" });
  return json(200, account);
};

const open = (path = "/accounts") =>
  render(
    <MemoryRouter initialEntries={[path]}>
      <App fetch={fakeFetch} />
    </MemoryRouter>,
  );
const properties = (label: string) => screen.findByRole("region", { name: label });
const click = async (name: string) => userEvent.click(await screen.findByRole("button", { name }));

beforeEach(() => {
  accounts = [account];
  calls = [];
  answer = undefined;
});
afterEach(() => {
  cleanup();
  sessionStorage.clear();
  localStorage.clear();
});

describe("describeAccount", () => {
  const CODES: Record<HealthCode, true> = {
    auth_failed: true,
    tls_failed: true,
    dns_failed: true,
    timeout: true,
    rate_limited: true,
    unavailable: true,
    unsupported: true,
  };

  it.each(Object.keys(CODES) as HealthCode[])("explains the health code %s", (code) => {
    const health = { status: "failed", code, isStale: true } as const;
    expect(describeAccount({ ...account, health }).help).toMatch(/\.$/);
  });

  it("tells that the data is old when the worker does not run", () => {
    const health = { status: "healthy", code: null, isStale: true } as const;
    const state = describeAccount({ ...account, health });
    expect(state).toMatchObject({ text: "Old data", tone: "warning" });
    expect(state.help).toContain("worker");
  });
});

describe("Accounts page", () => {
  it("shows the state, the times and the limits of an account", async () => {
    accounts = [{ ...account, coverage: { ...account.coverage, isTruncated: true } }];
    open();
    const card = within(await properties("Work"));
    expect(card.getByText("OK")).toBeDefined();
    expect(
      card.getByText(/last 30 days, up to 1,000 messages\. This Inbox has more/),
    ).toBeDefined();
  });

  describe("The list", () => {
    const make = (id: string, label: string, fields: Partial<Account> = {}): Account => ({
      ...account,
      id,
      label,
      ...fields,
    });
    const refused = {
      lifecycleState: "reauthorization_required",
      health: { status: "failed", code: "auth_failed", isStale: true },
      nextDueAt: null,
    } as const;
    const names = async () => {
      const list = within(await screen.findByRole("navigation", { name: "Accounts" }));
      return (await list.findAllByRole("button")).map(({ textContent }) => textContent);
    };

    it("sorts the accounts by domain, and shows the properties of only one", async () => {
      accounts = [make("1", "zoe@b.test"), make("2", "ann@c.test"), make("3", "bob@a.test")];
      open();
      await properties("bob@a.test");
      expect(await names()).toEqual([
        "bob@a.testIMAP · OK",
        "zoe@b.testIMAP · OK",
        "ann@c.testIMAP · OK",
      ]);
      await userEvent.click(screen.getByRole("button", { name: /^ann/ }));
      expect(await properties("ann@c.test")).toBeDefined();
      expect(screen.queryByRole("region", { name: "bob@a.test" })).toBeNull();
      expect(screen.getByRole("button", { name: /^ann/ }).getAttribute("aria-current")).toBe(
        "true",
      );

      cleanup();
      open();
      expect(await properties("ann@c.test")).toBeDefined();
    });

    it("selects an account with a problem first, and keeps it when the problem ends", async () => {
      accounts = [make("1", "ann@a.test"), make("2", "bob@b.test", refused)];
      open();
      await properties("bob@b.test");
      accounts = [make("1", "ann@a.test"), make("2", "bob@b.test")];
      await click("New password");
      await userEvent.type(screen.getByLabelText("New app password"), "fake-password");
      await click("Save and connect");
      await waitFor(() => expect(screen.queryByText("Sign-in refused")).toBeNull());
      expect(await properties("bob@b.test")).toBeDefined();
    });

    it("does not take an open form to another account", async () => {
      accounts = [make("1", "ann@a.test"), make("2", "bob@b.test")];
      open();
      await click("New password");
      await userEvent.type(screen.getByLabelText("New app password"), "fake-password");
      await userEvent.click(screen.getByRole("button", { name: /^bob/ }));
      await properties("bob@b.test");
      expect(screen.queryByLabelText("New app password")).toBeNull();
    });

    it("shows another account after the selected one is disconnected", async () => {
      accounts = [make("1", "ann@a.test"), make("2", "bob@b.test")];
      answer = () => {
        accounts = accounts.slice(1);
        return new Response(null, { status: 204 });
      };
      open();
      await click("Disconnect");
      await click("Yes, disconnect");
      expect(await properties("bob@b.test")).toBeDefined();
      expect(screen.queryByText(/deletes the password/)).toBeNull();
    });
  });

  it("pauses an active account and resumes a paused one", async () => {
    open();
    await screen.findByRole("button", { name: "Pause" });
    accounts = [{ ...account, lifecycleState: "paused", generation: 5, nextDueAt: null }];
    await click("Pause");
    await click("Resume");
    expect(calls).toEqual([
      { call: "PATCH /api/accounts/account-1", body: { generation: 4, paused: true } },
      { call: "PATCH /api/accounts/account-1", body: { generation: 5, paused: false } },
    ]);
  });

  it("asks for a check and shows that it runs", async () => {
    open();
    await screen.findByRole("button", { name: "Check now" });
    accounts = [{ ...account, nextDueAt: "2026-12-26T10:00:00.000Z" }];
    await click("Check now");
    expect(await screen.findByRole("button", { name: "Checking…" })).toBeDefined();
    expect(calls[0]?.call).toBe("POST /api/accounts/account-1/refresh");
  });

  it("disconnects only after a second question", async () => {
    open();
    await click("Disconnect");
    expect(screen.getByText(/mailbox at the provider does not change/)).toBeDefined();
    await click("Keep the account");
    expect(calls).toEqual([]);

    await click("Disconnect");
    await click("Yes, disconnect");
    expect(await screen.findByText("There are no accounts yet.")).toBeDefined();
    expect(calls.map(({ call }) => call)).toEqual(["DELETE /api/accounts/account-1"]);
  });

  describe("an account that never worked", () => {
    beforeEach(() => {
      accounts = [
        {
          ...account,
          username: "wrong@example.test",
          lifecycleState: "reauthorization_required",
          health: { status: "failed", code: "auth_failed", isStale: true },
          lastSuccessAt: null,
          nextDueAt: null,
        },
      ];
    });
    const edit = async (name: string, password?: string) => {
      open();
      await click("Edit user name or password");
      const field = screen.getByLabelText("Mail address or user name");
      expect(field).toHaveProperty("value", "wrong@example.test");
      await userEvent.clear(field);
      await userEvent.type(field, name);
      if (password) await userEvent.type(screen.getByLabelText(/^New app password/), password);
      accounts = [account];
      await click("Save and connect");
      await waitFor(() => expect(screen.queryByLabelText(/^New app password/)).toBeNull());
    };

    it("lets the owner correct only the user name", async () => {
      await edit(" a@example.test ");
      expect(calls).toEqual([
        {
          call: "POST /api/accounts/account-1/reconnect",
          body: { generation: 4, username: "a@example.test" },
        },
      ]);
    });

    it("sends the user name together with a new password", async () => {
      await edit("a@example.test", "fake-password");
      expect(calls[0]?.body).toEqual({
        generation: 4,
        username: "a@example.test",
        password: "fake-password",
      });
    });
  });

  it.each(["imap", "gmail"] as const)("renames an %s account", async (connectorKind) => {
    accounts = [{ ...account, connectorKind }];
    open();
    await click("Rename");
    const field = screen.getByLabelText("Name in InboxRove");
    expect(field).toHaveProperty("value", "Work");
    await userEvent.clear(field);
    await userEvent.type(field, " Private ");
    accounts = [{ ...account, label: "Private" }];
    await click("Save");
    expect(await properties("Private")).toBeDefined();
    expect(calls).toEqual([
      { call: "PATCH /api/accounts/account-1", body: { generation: 4, label: "Private" } },
    ]);
  });

  it("shows the user name of an IMAP account", async () => {
    open();
    expect(within(await properties("Work")).getByText("work@example.test")).toBeDefined();
  });

  it("does not ask for the user name of an account that has mail", async () => {
    open();
    await click("New password");
    expect(screen.queryByLabelText("Mail address or user name")).toBeNull();
    expect(screen.queryByRole("button", { name: "Edit user name or password" })).toBeNull();
    await userEvent.type(screen.getByLabelText("New app password"), "fake-password");
    await click("Save and connect");
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]?.body).toEqual({ generation: 4, password: "fake-password" });
  });

  it("explains a refused change", async () => {
    answer = () => refuse(409, "stale_generation");
    open();
    await click("Pause");
    expect((await screen.findByRole("alert")).textContent).toContain("changed in the meantime");
  });
});

describe("Google sign-in", () => {
  const SIGN_IN_URL = "https://accounts.google.com/o/oauth2/v2/auth?state=example";
  const gmail: Account = {
    ...account,
    connectorKind: "gmail",
    username: null,
    lifecycleState: "reauthorization_required",
    health: { status: "syncing", code: null, isStale: false },
    lastSuccessAt: null,
    nextDueAt: null,
  };
  let assign: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    assign = vi.spyOn(window.location, "assign").mockImplementation(() => undefined);
  });
  afterEach(() => assign.mockRestore());

  const addGmail = async () => {
    open("/accounts/new");
    const provider = await screen.findByLabelText("Provider");
    await userEvent.selectOptions(provider, "Gmail: sign in with Google");
    expect(screen.queryByLabelText("App password")).toBeNull();
    await userEvent.type(screen.getByLabelText("Name in InboxRove"), "My Gmail");
    await click("Continue to Google");
  };

  it("adds an account without a password and opens the page of Google", async () => {
    answer = (call) =>
      call.endsWith("/authorize") ? json(200, { authorizationUrl: SIGN_IN_URL }) : json(201, gmail);
    await addGmail();
    await waitFor(() => expect(assign).toHaveBeenCalledWith(SIGN_IN_URL));
    expect(calls).toEqual([
      { call: "POST /api/accounts", body: { connectorKind: "gmail", label: "My Gmail" } },
      { call: "POST /api/accounts/account-1/authorize", body: undefined },
    ]);
  });

  it("explains that InboxRove is not registered at Google", async () => {
    answer = () => refuse(400, "google_not_configured");
    await addGmail();
    expect((await screen.findByRole("alert")).textContent).toContain("google-sign-in.md");
    expect(assign).not.toHaveBeenCalled();
  });

  it("starts the sign-in again from the account, and not at another address", async () => {
    accounts = [gmail];
    answer = () => json(200, { authorizationUrl: "https://evil.example.test/" });
    open("/accounts?signin=failed");
    expect(await within(await properties("Work")).findByText("Sign-in needed")).toBeDefined();
    expect(screen.getByText(/sign-in did not finish/)).toBeDefined();
    expect(screen.queryByRole("button", { name: "New password" })).toBeNull();
    await click("Sign in with Google");
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(assign).not.toHaveBeenCalled();

    answer = () => json(200, { authorizationUrl: SIGN_IN_URL });
    await click("Sign in with Google");
    await waitFor(() => expect(assign).toHaveBeenCalledWith(SIGN_IN_URL));
  });
});

describe("Change from IMAP to the Google sign-in", () => {
  const SIGN_IN_URL = "https://accounts.google.com/o/oauth2/v2/auth?state=example";

  it("explains the change first, and then opens the page of Google", async () => {
    const assign = vi.spyOn(window.location, "assign").mockImplementation(() => undefined);
    const capabilities = { ...account.capabilities, canUseGoogleSignIn: true };
    accounts = [{ ...account, capabilities }];
    answer = () => json(200, { authorizationUrl: SIGN_IN_URL });
    open();
    await click("Change to Google sign-in");
    expect(screen.getByText(/deletes the app password/)).toBeDefined();
    await click("Cancel");
    expect(calls).toEqual([]);

    await click("Change to Google sign-in");
    await click("Continue to Google");
    await waitFor(() => expect(assign).toHaveBeenCalledWith(SIGN_IN_URL));
    expect(calls).toEqual([{ call: "POST /api/accounts/account-1/authorize", body: undefined }]);
    assign.mockRestore();
  });

  it("does not offer the change for another provider", async () => {
    open();
    await screen.findByRole("button", { name: "New password" });
    expect(screen.queryByRole("button", { name: "Change to Google sign-in" })).toBeNull();
  });
});

describe("Add account page", () => {
  const fill = async (label: string, value: string) =>
    userEvent.type(await screen.findByLabelText(label), value);

  it("shows the steps for an app password and sends the server of the provider", async () => {
    open("/accounts/new");
    await userEvent.selectOptions(await screen.findByLabelText("Provider"), "mail.com");
    expect(screen.getByText(/Turn on two-factor authentication/)).toBeDefined();
    await fill("Mail address or user name", "alice@example.test");
    await fill("App password", "fake-password");
    await click("Add the account");

    expect(await screen.findByRole("heading", { name: "Accounts" })).toBeDefined();
    expect(calls).toEqual([
      {
        call: "POST /api/accounts",
        body: {
          connectorKind: "imap",
          label: "alice@example.test",
          host: "imap.mail.com",
          port: 993,
          username: "alice@example.test",
          password: "fake-password",
        },
      },
    ]);
  });

  it("explains that the operator must permit another mail server, and keeps the values", async () => {
    answer = () => refuse(400, "host_not_allowed");
    open("/accounts/new");
    await userEvent.selectOptions(await screen.findByLabelText("Provider"), "Other mail server");
    await fill("IMAP server", "mail.example.test");
    await fill("Mail address or user name", "alice");
    await fill("App password", "fake-password");
    await fill("Name in InboxRove (optional)", "Home");
    await click("Add the account");

    expect((await screen.findByRole("alert")).textContent).toContain("IMAP_ALLOWED_HOSTS");
    expect(calls[0]?.body).toMatchObject({ host: "mail.example.test", port: 993, label: "Home" });
    await waitFor(() =>
      expect((screen.getByLabelText("IMAP server") as HTMLInputElement).value).toBe(
        "mail.example.test",
      ),
    );
  });
});

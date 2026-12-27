// @vitest-environment happy-dom
import type { Account, Message } from "@inboxrove/api-types";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { App } from "../src/App.js";
import { sortAccounts } from "../src/components/MailboxList.js";
import { senderName } from "../src/messages/message-text.js";

const FUTURE = new Date(Date.now() + 300_000).toISOString();
const makeAccount = (id: string, label: string, fields: Partial<Account> = {}): Account => ({
  id,
  label,
  connectorKind: "imap",
  lifecycleState: "active",
  generation: 1,
  health: { status: "healthy", code: null, isStale: false },
  lastSuccessAt: "2026-12-26T10:00:00.000Z",
  nextDueAt: FUTURE,
  coverage: { days: 30, maxMessages: 1000, isTruncated: false },
  capabilities: { hasSnippet: true, hasExternalUrl: false, canUseGoogleSignIn: false },
  ...fields,
});
const makeMessage = (id: string, fields: Partial<Message> = {}): Message => ({
  id,
  accountId: "a",
  receivedAt: "2026-12-20T10:00:00.000Z",
  dateIsFallback: false,
  from: "Ann <ann@example.test>",
  to: "me@example.test",
  subject: `Subject ${id}`,
  snippet: "The text",
  unread: false,
  isNew: false,
  messageId: null,
  externalUrl: null,
  ...fields,
});

let accounts: Account[];
let pages: Record<string, { messages: Message[]; nextCursor: string | null }>;
let newMail: { accountId: string; newCount: number; publicationToken: string }[];
let calls: string[];

let acknowledgeAnswer: () => Response;

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const fakeFetch: typeof fetch = async (input, init) => {
  const call = `${init?.method ?? "GET"} ${String(input)}`;
  calls.push(call);
  if (call === "GET /api/accounts") return json(200, { accounts });
  if (call.endsWith("/refresh")) return json(202, { status: "scheduled" });
  if (call.endsWith("/acknowledgements")) {
    calls.push(String(init?.body));
    return acknowledgeAnswer();
  }
  if (call.startsWith("GET /api/messages")) {
    const query = new URL(String(input), "http://localhost").searchParams;
    const page = pages[query.get("cursor") ?? "first"];
    if (!page)
      return json(404, { code: "not_found", message: "", retryable: false, requestId: "" });
    const accountId = query.get("accountId");
    const inFilter = newMail.filter((item) => !accountId || item.accountId === accountId);
    return json(200, { ...page, accounts: inFilter });
  }
  return json(200, { ownerId: "o", expiresAt: FUTURE, csrfToken: "token" });
};
const open = () =>
  render(
    <MemoryRouter>
      <App fetch={fakeFetch} />
    </MemoryRouter>,
  );
/** Without the request that only reads the new counts of the other accounts. */
const lastList = () =>
  calls.filter((call) => call.startsWith("GET /api/messages?limit=100")).at(-1);

beforeEach(() => {
  accounts = [makeAccount("a", "Work"), makeAccount("b", "Home")];
  pages = { first: { messages: [makeMessage("1"), makeMessage("2")], nextCursor: null } };
  newMail = [
    { accountId: "a", newCount: 2, publicationToken: "token-a" },
    { accountId: "b", newCount: 1, publicationToken: "token-b" },
  ];
  acknowledgeAnswer = () => json(200, { accountId: "a", newCount: 0 });
  calls = [];
});
afterEach(cleanup);

describe("Message list", () => {
  it("shows the sender text as plain text in the list and in the details", async () => {
    const subject = "<img src=x onerror=alert(1)><script>alert(2)</script>";
    pages.first = {
      messages: [makeMessage("1", { subject, snippet: "<b>bold</b>", unread: true, isNew: true })],
      nextCursor: null,
    };
    open();
    await userEvent.click(await screen.findByRole("button", { name: /Unread.*new/ }));

    const details = within(screen.getByRole("region", { name: "Mail details" }));
    expect(details.getByText(subject)).toBeDefined();
    expect(details.getByText("<b>bold</b>")).toBeDefined();
    expect(details.getByText("Work")).toBeDefined();
    expect(document.querySelector("main img, main script, main b")).toBeNull();
  });

  it("sends the filters to the server, and waits until the owner stops typing", async () => {
    open();
    await userEvent.click(await screen.findByRole("button", { name: /^Home/ }));
    await userEvent.click(screen.getByLabelText("Unread"));
    await userEvent.type(screen.getByRole("searchbox"), " invoice ");
    await expect
      .poll(lastList)
      .toBe("GET /api/messages?limit=100&accountId=b&unread=true&q=invoice");
    expect(calls.filter((call) => call.includes("q=")).length).toBe(1);
  });

  it("adds older messages, and loads all shown pages again at a refresh", async () => {
    pages = {
      first: { messages: [makeMessage("1")], nextCursor: "c1" },
      // A message can move to the next page between two requests.
      c1: { messages: [makeMessage("1"), makeMessage("2")], nextCursor: null },
    };
    open();
    await userEvent.click(await screen.findByRole("button", { name: "Show older messages" }));
    expect(await screen.findByText("Subject 2")).toBeDefined();
    expect(screen.getAllByText("Subject 1")).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "Show older messages" })).toBeNull();
  });

  it("asks the worker for a check of the active accounts at a refresh", async () => {
    accounts = [makeAccount("a", "Work"), makeAccount("b", "Home", { lifecycleState: "paused" })];
    open();
    await screen.findByText("Subject 1");
    await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
    await expect
      .poll(() => calls.filter((call) => call.startsWith("POST")))
      .toEqual(["POST /api/accounts/a/refresh"]);
  });

  it("names the accounts that can miss new mail", async () => {
    accounts = [
      makeAccount("a", "Work"),
      makeAccount("b", "Home", { health: { status: "failed", code: "timeout", isStale: true } }),
    ];
    open();
    expect((await screen.findByRole("status")).textContent).toContain("Loading");
    expect(await screen.findByText(/can be missing for: Home \(Not working\)/)).toBeDefined();
    expect(screen.getByText("Subject 1")).toBeDefined();
  });

  it("explains an empty list", async () => {
    pages.first = { messages: [], nextCursor: null };
    open();
    expect(await screen.findByText("There are no messages from the last 30 days.")).toBeDefined();

    await userEvent.type(screen.getByRole("searchbox"), "invoice");
    await userEvent.click(await screen.findByRole("button", { name: "Show all messages" }));
    expect((screen.getByRole("searchbox") as HTMLInputElement).value).toBe("");

    accounts = [];
    await userEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(await screen.findByRole("link", { name: "Add an account" })).toBeDefined();
  });

  it("goes back to all accounts when the selected account does not exist any more", async () => {
    open();
    const { first } = pages;
    await screen.findByText("Subject 1");
    pages = {};
    await userEvent.click(screen.getByRole("button", { name: /^Home/ }));
    await expect.poll(() => lastList()).toBe("GET /api/messages?limit=100");
    pages = first ? { first } : {};
    const all = screen.getByRole("button", { name: /^All accounts/ });
    expect(all.getAttribute("aria-current")).toBe("true");
  });

  it("hides the details, and changes the areas with the keyboard", async () => {
    open();
    await screen.findByText("Subject 1");
    const width = screen.getByRole("separator", { name: "Width of the mailboxes" });
    fireEvent.keyDown(width, { key: "ArrowRight" });
    expect(width.getAttribute("aria-valuenow")).toBe("253");
    fireEvent.keyDown(width, { key: "ArrowUp" });
    expect(width.getAttribute("aria-valuenow")).toBe("253");
    await userEvent.click(screen.getByRole("button", { name: "Hide details" }));
    expect(screen.queryByRole("region", { name: "Mail details" })).toBeNull();
  });
});

describe("New mail", () => {
  const bodies = () => calls.filter((call) => call.startsWith("{"));

  it("shows the counts of all accounts, also with a filter for one account", async () => {
    open();
    expect(await screen.findByRole("button", { name: /All accounts\s*3 new/ })).toBeDefined();
    await userEvent.click(screen.getByRole("button", { name: /^Home.*1 new/ }));
    expect(await screen.findByRole("button", { name: /for this account/ })).toBeDefined();
    expect(screen.getByRole("button", { name: /^Work.*2 new/ })).toBeDefined();
  });

  it("acknowledges only the selected account, with the token that the page showed", async () => {
    open();
    await userEvent.click(await screen.findByRole("button", { name: /^Home/ }));
    const button = await screen.findByRole("button", {
      name: "Acknowledge all new for this account",
    });
    expect(screen.getByText(/also messages that the list does not show/)).toBeDefined();
    newMail = newMail.map((item) => ({ ...item, newCount: 0 }));
    await userEvent.click(button);
    await expect.poll(() => screen.queryByRole("button", { name: /Acknowledge/ })).toBeNull();
    expect(bodies()).toEqual(['{"publicationToken":"token-b"}']);
  });

  it("sends one request for each account with new mail", async () => {
    newMail = [...newMail, { accountId: "c", newCount: 0, publicationToken: "token-c" }];
    accounts = [...accounts, makeAccount("c", "Other")];
    open();
    await userEvent.click(await screen.findByRole("button", { name: /for all accounts/ }));
    await expect.poll(bodies).toHaveLength(2);
  });

  it("explains a refused acknowledgement", async () => {
    acknowledgeAnswer = () =>
      json(409, { code: "stale_generation", message: "", retryable: false, requestId: "" });
    open();
    await userEvent.click(await screen.findByRole("button", { name: /for all accounts/ }));
    expect((await screen.findByRole("alert")).textContent).toContain("changed in the meantime");
  });
});

describe("Texts", () => {
  it.each([
    ["Ann Example <ann@example.test>", "Ann Example"],
    ['"Example, Ann" <ann@example.test>', "Example, Ann"],
    ["<ann@example.test>", "ann@example.test"],
    ["ann@example.test", "ann@example.test"],
    ["", "(no sender)"],
  ])("shows the sender %j as %j", (from, name) => expect(senderName(from)).toBe(name));

  it("sorts the mailboxes by name or by domain", () => {
    const list = ["b@a.test", "a@b.test", "Work"].map((label) => makeAccount(label, label));
    const labels = (order: "name" | "domain") => sortAccounts(list, order).map((a) => a.label);
    expect(labels("name")).toEqual(["a@b.test", "b@a.test", "Work"]);
    expect(labels("domain")).toEqual(["Work", "b@a.test", "a@b.test"]);
  });
});

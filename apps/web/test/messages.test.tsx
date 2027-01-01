// @vitest-environment happy-dom
import type { Account, Message, MessageText } from "@inboxrove/api-types";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { App } from "../src/App.js";
import { sortAccounts } from "../src/components/MailboxList.js";
import { COUNT_INTERVAL_MS } from "../src/tab/use-new-mail.js";
import { nextCheckText } from "../src/messages/StatusLine.js";
import { senderName } from "../src/messages/message-text.js";

const FUTURE = new Date(Date.now() + 300_000).toISOString();
const makeAccount = (id: string, label: string, fields: Partial<Account> = {}): Account => ({
  id,
  label,
  connectorKind: "imap",
  username: "work@example.test",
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
  isImportant: false,
  isNew: false,
  messageId: null,
  externalUrl: null,
  ...fields,
});

let accounts: Account[];
let pages: Record<string, { messages: Message[]; nextCursor: string | null }>;
let newMail: {
  accountId: string;
  newCount: number;
  unreadCount: number;
  totalCount: number;
  publicationToken: string;
}[];
let calls: string[];
/** A test can hold the answer with the accounts. */
let accountsGate: Promise<void> | undefined;

let acknowledgeAnswer: () => Response;
let starAnswer: (call: string, body: string) => Response;
/** The answers to the requests for a full text, in order. The last one stays. */
let textAnswers: MessageText[];
const makeText = (fields: Partial<MessageText>): MessageText => ({
  status: "loading",
  text: null,
  isCut: false,
  links: [],
  problem: null,
  ...fields,
});

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
const fakeFetch: typeof fetch = async (input, init) => {
  const call = `${init?.method ?? "GET"} ${String(input)}`;
  calls.push(call);
  if (call === "GET /api/accounts") {
    await accountsGate;
    return json(200, { accounts });
  }
  if (call.endsWith("/refresh")) return json(202, { status: "scheduled" });
  if (call.endsWith("/acknowledgements")) {
    calls.push(String(init?.body));
    return acknowledgeAnswer();
  }
  if (call.endsWith("/text")) {
    return json(200, textAnswers.length > 1 ? textAnswers.shift() : textAnswers[0]);
  }
  if (call.startsWith("PATCH /api/messages/")) return starAnswer(call, String(init?.body));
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
    { accountId: "a", newCount: 2, unreadCount: 5, totalCount: 40, publicationToken: "token-a" },
    { accountId: "b", newCount: 1, unreadCount: 7, totalCount: 60, publicationToken: "token-b" },
  ];
  acknowledgeAnswer = () => json(200, { accountId: "a", newCount: 0 });
  starAnswer = (call, body) => {
    const { isImportant } = JSON.parse(body) as { isImportant: boolean };
    const messages = (pages.first?.messages ?? []).map((item) =>
      call.endsWith(`/${item.id}`) ? { ...item, isImportant } : item,
    );
    pages.first = { messages, nextCursor: null };
    return json(
      200,
      messages.find(({ id }) => call.endsWith(`/${id}`)),
    );
  };
  textAnswers = [makeText({ status: "ready", text: "First line\n<b>Last line</b>" })];
  calls = [];
  accountsGate = undefined;
});
afterEach(() => {
  cleanup();
  localStorage.clear();
});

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
    // The text is not in the area of the header.
    const header = within(details.getByRole("region", { name: "Mail header" }));
    const text = within(details.getByRole("region", { name: "Mail text" }));
    expect(header.getByRole("heading", { name: subject })).toBeDefined();
    expect(header.queryByText("<b>bold</b>")).toBeNull();
    expect(text.getByText("<b>bold</b>").getAttribute("dir")).toBe("auto");
    expect(document.querySelector("main img, main script, main b")).toBeNull();
  });

  describe("The full text", () => {
    const textCalls = () => calls.filter((call) => call.endsWith("/text"));
    const openFirst = async () => {
      open();
      const list = await screen.findByRole("region", { name: "Messages" });
      const row = await within(list).findByRole("button", { name: /Subject 1/ });
      expect(textCalls()).toEqual([]);
      await userEvent.click(row);
      return within(screen.getByRole("region", { name: "Mail text" }));
    };
    const FULL = /First line\s<b>Last line<\/b>/;

    it("comes only for the open message, and replaces the start of the text", async () => {
      textAnswers.unshift(makeText({}), makeText({}));
      const area = await openFirst();
      expect(area.getByText("The text")).toBeDefined();
      expect(area.getByText("Loading the full text…")).toBeDefined();
      const text = await area.findByText(FULL, undefined, { timeout: 5_000 });
      expect(text.getAttribute("dir")).toBe("auto");
      expect(text.className).toContain("whitespace-pre-wrap");
      expect(area.queryByText("The text")).toBeNull();
      expect(document.querySelector("main b")).toBeNull();
      expect(textCalls()).toEqual([
        "POST /api/messages/1/text",
        "GET /api/messages/1/text",
        "GET /api/messages/1/text",
      ]);
    });

    it("does not read messages that the owner only passes", async () => {
      await openFirst();
      await userEvent.click(screen.getByRole("button", { name: /Subject 2/ }));
      await screen.findByText(FULL);
      expect(textCalls()).toEqual(["POST /api/messages/2/text"]);
    });

    it("shows the reason of a failure and the start of the text, and tries again", async () => {
      textAnswers.unshift(makeText({ status: "failed", problem: "timeout" }));
      const area = await openFirst();
      const alert = await area.findByRole("alert");
      expect(alert.textContent).toContain("The mail server did not answer in time.");
      expect(area.getByText("The text")).toBeDefined();
      await userEvent.click(area.getByRole("button", { name: "Try again" }));
      await area.findByText(FULL);
      expect(area.queryByRole("alert")).toBeNull();
    });

    it("opens links in a new tab, and shows the real website", async () => {
      const text = "Read https://a.test/x or Track it or bank.test or bad";
      const link = (label: string, url: string) => {
        const start = text.indexOf(label);
        return { start, end: start + label.length, url };
      };
      textAnswers = [
        makeText({
          status: "ready",
          text,
          links: [
            link("https://a.test/x", "https://a.test/x"),
            link("Track it", "https://www.click.test/?id=1"),
            link("bank.test", "https://evil.test/bank.test"),
            link("bad", "javascript:alert(1)"),
          ],
        }),
      ];
      const area = await openFirst();
      const links = await area.findAllByRole("link");
      expect(links.map((item) => [item.textContent, item.getAttribute("href")])).toEqual([
        ["https://a.test/x", "https://a.test/x"],
        ["Track it", "https://www.click.test/?id=1"],
        ["bank.test", "https://evil.test/bank.test"],
      ]);
      for (const item of links) {
        expect(item.getAttribute("target")).toBe("_blank");
        expect(item.getAttribute("rel")).toBe("noopener noreferrer");
      }
      expect(links[0]?.parentElement?.textContent).toBe(
        "Read https://a.test/x or Track it (click.test) or bank.test " +
          "(Careful: this opens evil.test) or bad",
      );
    });

    it.each([
      [{ text: "" }, "This message has no text that InboxRove can show."],
      [{ text: "Long", isCut: true }, "The message is very long, so its end is missing."],
    ])("explains %j", async (fields, note) => {
      textAnswers = [makeText({ status: "ready", ...fields })];
      const area = await openFirst();
      expect(await area.findByText((content) => content.startsWith(note))).toBeDefined();
    });
  });

  it("sorts the mailboxes by domain, and keeps another choice after a reload", async () => {
    accounts = [makeAccount("a", "ann@b.test"), makeAccount("b", "zoe@a.test")];
    const names = async () => {
      const list = await screen.findByRole("navigation", { name: "Mailboxes" });
      await within(list).findByRole("button", { name: /ann@b/ });
      return within(list)
        .getAllByRole("button", { name: /@/ })
        .map((item) => item.textContent.slice(0, 10));
    };
    open();
    expect(await names()).toEqual(["zoe@a.test", "ann@b.test"]);
    await userEvent.selectOptions(screen.getByLabelText("Sort mailboxes"), "By name");
    expect(await names()).toEqual(["ann@b.test", "zoe@a.test"]);
    cleanup();
    open();
    expect(await names()).toEqual(["ann@b.test", "zoe@a.test"]);

    localStorage.setItem("inboxrove.mailbox-order", "other");
    cleanup();
    open();
    expect(await names()).toEqual(["zoe@a.test", "ann@b.test"]);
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

  describe("The star", () => {
    const starIn = (area: HTMLElement) => within(area).getByRole("button", { name: "Important" });
    const rowOf = async (text: string) => {
      const list = screen.getByRole("region", { name: "Messages" });
      return (await within(list).findByText(text)).closest("li") as HTMLElement;
    };

    it("marks a message in the list and in the details, and does not open it", async () => {
      open();
      await screen.findByText("Subject 1");
      expect(starIn(await rowOf("Subject 1")).getAttribute("aria-pressed")).toBe("false");
      await userEvent.click(starIn(await rowOf("Subject 1")));
      await expect
        .poll(async () => starIn(await rowOf("Subject 1")).getAttribute("aria-pressed"))
        .toBe("true");
      expect(starIn(await rowOf("Subject 2")).getAttribute("aria-pressed")).toBe("false");
      expect(screen.getByText("Select a message to see its details.")).toBeDefined();

      await userEvent.click(screen.getByText("Subject 1"));
      const details = screen.getByRole("region", { name: "Mail details" });
      expect(starIn(details).getAttribute("aria-pressed")).toBe("true");
      // With the filter, the message leaves the list. The details still show the new state.
      starAnswer = () => {
        const [first, ...others] = pages.first?.messages ?? [];
        pages.first = { messages: others, nextCursor: null };
        return json(200, { ...first, isImportant: false });
      };
      await userEvent.click(starIn(details));
      await expect.poll(() => starIn(details).getAttribute("aria-pressed")).toBe("false");
    });

    it("filters the list, and explains an empty one", async () => {
      open();
      await screen.findByText("Subject 1");
      pages.first = { messages: [], nextCursor: null };
      await userEvent.click(screen.getByLabelText("Important", { selector: "input" }));
      expect(await screen.findByText(/There are no important messages\. To mark/)).toBeDefined();
      expect(lastList()).toBe("GET /api/messages?limit=100&important=true");
      await userEvent.click(screen.getByRole("button", { name: "Show all messages" }));
      await expect.poll(lastList).toBe("GET /api/messages?limit=100");
    });

    it("shows an error when the server refuses the star", async () => {
      starAnswer = () =>
        json(404, { code: "not_found", message: "", retryable: false, requestId: "" });
      open();
      await screen.findByText("Subject 1");
      await userEvent.click(starIn(await rowOf("Subject 1")));
      expect(await screen.findByRole("alert")).toBeDefined();
    });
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
    await userEvent.click(screen.getByRole("button", { name: "Check mail" }));
    await expect
      .poll(() => calls.filter((call) => call.startsWith("POST")))
      .toEqual(["POST /api/accounts/a/refresh"]);
  });

  it("permits a check only when the accounts are known", async () => {
    let release: () => void = () => undefined;
    accountsGate = new Promise((resolve) => (release = resolve));
    open();
    const button = await screen.findByRole<HTMLButtonElement>("button", { name: "Check mail" });
    expect(button.disabled).toBe(true);
    release();
    await screen.findByText("Subject 1");
    expect(button.disabled).toBe(false);
  });

  it("names the accounts that can miss new mail", async () => {
    accounts = [
      makeAccount("a", "Work"),
      makeAccount("b", "Home", { health: { status: "failed", code: "timeout", isStale: true } }),
    ];
    open();
    expect((await screen.findByText("Loading…")).role).toBe("status");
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
    await userEvent.click(screen.getByRole("button", { name: "Check mail" }));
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
    expect(width.getAttribute("aria-valuenow")).toBe("293");
    fireEvent.keyDown(width, { key: "ArrowUp" });
    expect(width.getAttribute("aria-valuenow")).toBe("293");
    await userEvent.click(screen.getByRole("button", { name: "Hide details" }));
    expect(screen.queryByRole("region", { name: "Mail details" })).toBeNull();
  });
});

describe("Counts and colors", () => {
  const statusLine = async () => (await screen.findByRole("contentinfo")).textContent;

  it("shows the counts of the selected accounts in the status line", async () => {
    open();
    await screen.findByText("Subject 1");
    expect(await statusLine()).toMatch(/New: 3.*Unread: 12.*Total: 100.*5 minutes/);
    await userEvent.click(screen.getByRole("button", { name: /^Home.*7 unread.*1 new/ }));
    await expect.poll(statusLine).toMatch(/New: 1.*Unread: 7.*Total: 60/);
  });

  it("gives each account its own color, in the mailboxes and in the list", async () => {
    pages.first = {
      messages: [makeMessage("1"), makeMessage("2", { accountId: "b" })],
      nextCursor: null,
    };
    open();
    const colorOf = (element: Element | null) =>
      /text-account-\d/.exec(element?.className ?? "")?.[0];
    const rowColor = (text: string) => colorOf(screen.getByText(text).closest("button"));
    await screen.findByText("Subject 1");
    expect(rowColor("Subject 1")).toBeDefined();
    expect(rowColor("Subject 1")).not.toBe(rowColor("Subject 2"));
    const mailboxes = within(screen.getByRole("navigation", { name: "Mailboxes" }));
    expect(colorOf(mailboxes.getByRole("button", { name: /^Home/ }))).toBe(rowColor("Subject 2"));
  });

  it("lets the browser find the direction of the sender and the subject", async () => {
    pages.first = {
      messages: [makeMessage("1", { from: "דנה <dana@example.test>", subject: "שלום" })],
      nextCursor: null,
    };
    open();
    expect((await screen.findByText("שלום")).getAttribute("dir")).toBe("auto");
    expect(screen.getByText("דנה").getAttribute("dir")).toBe("auto");
  });

  it.each([
    [[], "No check is planned"],
    [[{ lifecycleState: "paused" as const }], "No check is planned"],
    [[{ nextDueAt: "2026-12-26T10:00:00.000Z" }, {}], "Checking now"],
    [[{ nextDueAt: "2026-12-26T10:00:31.000Z" }], "1 minute until the next check"],
    [
      [{ nextDueAt: "2026-12-26T10:09:00.000Z" }, { nextDueAt: "2026-12-26T10:03:10.000Z" }],
      "4 minutes until the next check",
    ],
  ])("tells when the next check is: %j", (list, text) => {
    const shown = list.map((fields) => makeAccount("a", "Work", fields));
    expect(nextCheckText(shown, Date.parse("2026-12-26T10:00:00.000Z"))).toBe(text);
  });
});

describe("Tab icon", () => {
  const icon = () =>
    decodeURIComponent(document.querySelector<HTMLLinkElement>('link[rel="icon"]')?.href ?? "");

  it("shows the new messages of all accounts, until the owner acknowledges them", async () => {
    open();
    await expect.poll(icon).toContain(">3</text>");
    await userEvent.click(await screen.findByRole("button", { name: /^Home/ }));
    const button = await screen.findByRole("button", { name: /for this account/ });
    expect(icon()).toContain(">3</text>");
    newMail = newMail.map((item) => (item.accountId === "b" ? { ...item, newCount: 0 } : item));
    await userEvent.click(button);
    await expect.poll(icon).toContain(">2</text>");
  });

  it("counts new mail also while the tab is in the background", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const visibility = vi.spyOn(document, "visibilityState", "get");
    try {
      open();
      await expect.poll(icon).toContain(">3</text>");
      visibility.mockReturnValue("hidden");
      newMail = newMail.map((item) => ({ ...item, newCount: 70 }));
      await vi.advanceTimersByTimeAsync(COUNT_INTERVAL_MS);
      await expect.poll(icon).toContain(">99+</text>");
    } finally {
      visibility.mockRestore();
      vi.useRealTimers();
    }
  });

  it("has no number without new mail and after the sign-out", async () => {
    newMail = newMail.map((item) => ({ ...item, newCount: 0 }));
    const { unmount } = open();
    await screen.findByText("Subject 1");
    expect(icon()).toMatch(/^data:image\/svg/);
    expect(icon()).not.toContain("<text");
    unmount();

    newMail = newMail.map((item) => ({ ...item, newCount: 4 }));
    open();
    await expect.poll(icon).toContain(">8</text>");
    await userEvent.click(screen.getByRole("button", { name: "Sign out" }));
    await expect.poll(icon).not.toContain("<text");
  });
});

describe("Notice of new mail", () => {
  const notice = () => screen.getByRole("status", { name: "New mail" }).textContent;
  const arrive = (counts: Record<string, number>) => {
    newMail = newMail.map((item) => ({
      ...item,
      newCount: item.newCount + (counts[item.accountId] ?? 0),
      publicationToken: `${item.publicationToken}+`,
    }));
  };
  const permit = (permission: NotificationPermission) => {
    const shown: { title: string; body?: string; tag?: string }[] = [];
    class FakeNotification {
      onclick: (() => void) | null = null;
      static permission = permission;
      static requestPermission = async () => (FakeNotification.permission = "granted");
      constructor(title: string, { body, tag }: NotificationOptions) {
        shown.push({ title, ...(body && { body }), ...(tag && { tag }) });
      }
    }
    vi.stubGlobal("Notification", FakeNotification);
    return shown;
  };
  afterEach(() => vi.unstubAllGlobals());

  it("tells how many messages arrived in which mailbox since the last check", async () => {
    const shown = permit("granted");
    open();
    await screen.findByText("Subject 1");
    // The messages that are new at the start give no notice.
    expect(notice()).toBe("");
    expect(shown).toEqual([]);

    arrive({ a: 3, b: 1 });
    await userEvent.click(screen.getByRole("button", { name: "Check mail" }));
    await expect.poll(notice).toContain("New mail: 3 in Work, 1 in Home");
    expect(shown).toEqual([
      { title: "New mail", body: "3 in Work, 1 in Home", tag: "token-a+,token-b+" },
    ]);

    arrive({ b: 2 });
    await userEvent.click(screen.getByRole("button", { name: "Check mail" }));
    await expect.poll(notice).toContain("New mail: 2 in Home");
    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(notice()).toBe("");
    expect(shown).toHaveLength(2);
  });

  it("gives no notice after an acknowledgement", async () => {
    const shown = permit("granted");
    open();
    const button = await screen.findByRole("button", { name: /for all accounts/ });
    newMail = newMail.map((item) => ({ ...item, newCount: 0 }));
    await userEvent.click(button);
    await expect.poll(() => screen.queryByRole("button", { name: /Acknowledge/ })).toBeNull();
    expect(notice()).toBe("");
    expect(shown).toEqual([]);
  });

  it("asks for the permission only after a click", async () => {
    const shown = permit("default");
    open();
    await userEvent.click(await screen.findByRole("button", { name: "Notify me" }));
    await expect.poll(() => screen.queryByRole("button", { name: "Notify me" })).toBeNull();
    arrive({ a: 1 });
    await userEvent.click(screen.getByRole("button", { name: "Check mail" }));
    await expect.poll(() => shown.map(({ body }) => body)).toEqual(["1 in Work"]);
  });

  it("still shows the notice in the page when the owner refused", async () => {
    const shown = permit("denied");
    open();
    await screen.findByText("Subject 1");
    expect(screen.queryByRole("button", { name: "Notify me" })).toBeNull();
    arrive({ a: 1 });
    await userEvent.click(screen.getByRole("button", { name: "Check mail" }));
    await expect.poll(notice).toContain("1 in Work");
    expect(shown).toEqual([]);
  });
});

describe("New mail", () => {
  const bodies = () => calls.filter((call) => call.startsWith("{"));

  it("shows the counts of all accounts, also with a filter for one account", async () => {
    open();
    expect(
      await screen.findByRole("button", { name: /All accounts.*12 unread.*3 new/ }),
    ).toBeDefined();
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
    newMail = [
      ...newMail,
      { accountId: "c", newCount: 0, unreadCount: 0, totalCount: 0, publicationToken: "token-c" },
    ];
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
    const list: Account[] = [
      ...["z@z.test", "b@a.test", "a@b.test"].map((label) => makeAccount(label, label)),
      // A label without an address: the domain comes from the sign-in.
      { ...makeAccount("1", "Work"), username: "work@a.test" },
      { ...makeAccount("2", "Home"), connectorKind: "gmail", username: null },
    ];
    const labels = (order: "name" | "domain") => sortAccounts(list, order).map((a) => a.label);
    expect(labels("name")).toEqual(["a@b.test", "b@a.test", "Home", "Work", "z@z.test"]);
    expect(labels("domain")).toEqual(["b@a.test", "Work", "a@b.test", "Home", "z@z.test"]);
  });
});

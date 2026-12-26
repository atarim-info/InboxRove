import { ImapTestServer, type TestServerMail } from "@inboxrove/test-kit";
import { addAccount, expect, test } from "./fixtures.js";

const USER = "owner@example.test";
const PASSWORD = "fake-list-password";
const HTML_SUBJECT = "<script>document.title='attack'</script><b>Invoice</b>";

const mail = (subject: string, minutesAgo: number, unread: boolean): TestServerMail => {
  const receivedAt = new Date(Date.now() - minutesAgo * 60_000);
  return {
    headers: [
      "From: Ann Example <ann@example.test>",
      `To: ${USER}`,
      `Subject: ${subject}`,
      `Date: ${receivedAt.toUTCString().replace("GMT", "+0000")}`,
      "Content-Type: text/plain; charset=utf-8",
    ].join("\r\n"),
    body: `Text of ${subject}`,
    receivedAt,
    unread,
  };
};

test("filters, searches, pages and opens messages without a change at the provider", async ({
  ownerPage: page,
}) => {
  const server = await ImapTestServer.start({ user: USER, password: PASSWORD });
  try {
    server.deliver([
      ...Array.from({ length: 120 }, (_, i) => mail(`Report ${i}`, 200 - i, false)),
      mail(HTML_SUBJECT, 1, true),
    ]);
    const account = { port: String(server.port), username: USER, password: PASSWORD };
    await addAccount(page, { ...account, label: "Work" });
    const card = page.getByRole("listitem", { name: "Work" });
    await expect(card.getByText("OK", { exact: true })).toBeVisible();
    await page.getByRole("link", { name: "InboxRove" }).click();

    const list = page.getByRole("region", { name: "Messages" });
    const rows = list.getByRole("listitem");
    await expect(rows).toHaveCount(100);
    await expect(rows.first()).toContainText(HTML_SUBJECT);
    await list.getByRole("button", { name: "Show older messages" }).click();
    await expect(rows).toHaveCount(121);
    await expect(rows.last()).toContainText("Report 0");

    await page.getByRole("searchbox").fill("report 57");
    await expect(rows).toHaveCount(1);
    await page.getByRole("searchbox").fill("");
    await page.getByLabel("Unread").check();
    await expect(rows).toHaveCount(1);

    await rows.first().getByRole("button").click();
    const details = page.getByRole("region", { name: "Mail details" });
    await expect(details.getByText(HTML_SUBJECT, { exact: true })).toBeVisible();
    await expect(details.getByText(`Text of ${HTML_SUBJECT}`)).toBeVisible();
    await expect(details.getByText("Unread at the provider")).toBeVisible();
    await expect(page).toHaveTitle("InboxRove");
    await expect(page.locator("main b, main script")).toHaveCount(0);

    // A new check reads the state at the provider again. The message is still unread there.
    const signIns = server.signInCount;
    await page.getByRole("button", { name: "Refresh" }).click();
    await expect.poll(() => server.signInCount).toBeGreaterThan(signIns);
    await expect(details.getByText("Unread at the provider")).toBeVisible();
    expect(server.trace.join("\n")).not.toMatch(/\b(STORE|SELECT|COPY|MOVE|APPEND|EXPUNGE)\b/);
    expect(server.trace.join("\n")).not.toMatch(/BODY\[/);
  } finally {
    await server.close();
  }
});

import { ImapTestServer } from "@inboxrove/test-kit";
import { addAccount, expect, test } from "./fixtures.js";
import { PASSWORD, USER, mail } from "./test-mail.js";

const HTML_SUBJECT = "<script>document.title='attack'</script><b>Invoice</b>";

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

    await rows.first().getByRole("button", { name: HTML_SUBJECT }).click();
    const details = page.getByRole("region", { name: "Mail details" });
    await expect(details.getByText(HTML_SUBJECT, { exact: true })).toBeVisible();
    await expect(details.getByText(`Text of ${HTML_SUBJECT}`)).toBeVisible();
    await expect(details.getByText("InboxRove shows no pictures")).toBeVisible();
    // Only the open message was read.
    const fullReads = server.trace.filter((line) => line.includes("<0.524288>"));
    expect(fullReads).toHaveLength(1);
    await expect(details.getByText("Unread at the provider")).toBeVisible();
    await expect(page).toHaveTitle("Messages – InboxRove");
    await expect(page.locator("main b, main script")).toHaveCount(0);

    // The star is only in InboxRove, and it stays after a reload.
    await rows.first().getByRole("button", { name: "Important" }).click();
    await expect(details.getByRole("button", { name: "Important" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await page.reload();
    await expect(rows).toHaveCount(100);
    await page.getByRole("checkbox", { name: "Important" }).check();
    await expect(rows).toHaveCount(1);
    await rows.first().getByRole("button", { name: HTML_SUBJECT }).click();

    // A new check reads the state at the provider again. The message is still unread there.
    const signIns = server.signInCount;
    await page.getByRole("button", { name: "Check mail" }).click();
    await expect.poll(() => server.signInCount).toBeGreaterThan(signIns);
    await expect(details.getByText("Unread at the provider")).toBeVisible();
    expect(server.trace.join("\n")).not.toMatch(/\b(STORE|SELECT|COPY|MOVE|APPEND|EXPUNGE)\b/);
    expect(server.trace.join("\n")).not.toMatch(/BODY\[/);
  } finally {
    await server.close();
  }
});

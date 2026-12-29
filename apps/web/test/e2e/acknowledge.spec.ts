import { ImapTestServer } from "@inboxrove/test-kit";
import { addAccount, expect, test } from "./fixtures.js";
import { PASSWORD, USER, mail } from "./test-mail.js";

test("counts new mail until the owner acknowledges it, also with an old second tab", async ({
  ownerPage: page,
}) => {
  const server = await ImapTestServer.start({ user: USER, password: PASSWORD });
  try {
    server.deliver([mail("Before the first check", 60, true)]);
    const account = { port: String(server.port), username: USER, password: PASSWORD };
    await addAccount(page, { ...account, label: "Work" });
    const card = page.getByRole("listitem", { name: "Work" });
    await expect(card.getByText("OK", { exact: true })).toBeVisible();
    await page.getByRole("link", { name: "InboxRove" }).click();

    // The first check is silent.
    const list = page.getByRole("region", { name: "Messages" });
    await expect(list.getByRole("listitem")).toHaveCount(1);
    const acknowledge = page.getByRole("button", { name: /^Acknowledge all new/ });
    await expect(acknowledge).toBeHidden();

    server.deliver([mail("First new", 2, true), mail("Second new", 1, true)]);
    await page.getByRole("button", { name: "Check mail" }).click();
    const mailbox = page.getByRole("button", { name: /^Work/ });
    await expect(mailbox).toContainText("2 new");
    const notice = page.getByRole("status", { name: "New mail" });
    await expect(notice).toContainText("2 in Work");
    await notice.getByRole("button", { name: "Close" }).click();

    const oldTab = await page.context().newPage();
    await oldTab.goto("/");
    await expect(oldTab.getByRole("button", { name: /^Work/ })).toContainText("2 new");

    await acknowledge.click();
    await expect(acknowledge).toBeHidden();
    await expect(mailbox).not.toContainText("new");

    // One more message arrives. The old tab knows nothing about it.
    server.deliver([mail("Third new", 0, true)]);
    await page.getByRole("button", { name: "Check mail" }).click();
    await expect(mailbox).toContainText("1 new");
    await oldTab.getByRole("button", { name: /^Acknowledge all new/ }).click();
    await expect(oldTab.getByRole("button", { name: /^Work/ })).toContainText("1 new");
    await page.reload();
    await expect(mailbox).toContainText("1 new");
    expect(server.trace.join("\n")).not.toMatch(/\bSTORE\b/);
  } finally {
    await server.close();
  }
});

import process from "node:process";
import { addAccount, expect, test } from "./fixtures.js";

// The test mailbox of infra/compose.dev.yaml. The password is not a secret.
const MAILBOX = {
  port: process.env.GREENMAIL_IMAP_PORT ?? "3143",
  username: "alice",
  password: "dev-pass-alice",
};

test("adds an account, sees it work, pauses, resumes and disconnects it", async ({ ownerPage }) => {
  await addAccount(ownerPage, { ...MAILBOX, label: "Test mailbox" });
  const card = ownerPage.getByRole("listitem", { name: "Test mailbox" });
  await expect(card.getByText("OK", { exact: true })).toBeVisible();
  await expect(card.getByText("None yet")).toBeHidden();

  await card.getByRole("button", { name: "Pause" }).click();
  await expect(card.getByText("Paused", { exact: true })).toBeVisible();
  await expect(card.getByText("Not planned")).toBeVisible();
  await card.getByRole("button", { name: "Resume" }).click();
  await expect(card.getByText("OK", { exact: true })).toBeVisible();

  await card.getByRole("button", { name: "Disconnect" }).click();
  await card.getByRole("button", { name: "Yes, disconnect" }).click();
  await expect(ownerPage.getByText("There are no accounts yet.")).toBeVisible();
});

test("tells the owner what to do after a wrong password", async ({ ownerPage }) => {
  await addAccount(ownerPage, { ...MAILBOX, password: "wrong-password", label: "Test mailbox" });
  const card = ownerPage.getByRole("listitem", { name: "Test mailbox" });
  await expect(card.getByText("Sign-in refused")).toBeVisible();
  await expect(card.getByText(/add it again with a new app password/)).toBeVisible();
  await expect(ownerPage.locator("body")).not.toContainText("wrong-password");
});

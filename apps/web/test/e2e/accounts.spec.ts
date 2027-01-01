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
  const card = ownerPage.getByRole("region", { name: "Test mailbox" });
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

test("lets the owner enter a new password after a wrong one", async ({ ownerPage }) => {
  await addAccount(ownerPage, { ...MAILBOX, password: "wrong-password", label: "Test mailbox" });
  const card = ownerPage.getByRole("region", { name: "Test mailbox" });
  await expect(card.getByText("Sign-in refused")).toBeVisible();
  await expect(card.getByText(/enter a new app password/)).toBeVisible();
  await expect(ownerPage.locator("body")).not.toContainText("wrong-password");

  await card.getByRole("button", { name: "Edit user name or password" }).click();
  await card.getByLabel(/^New app password/).fill(MAILBOX.password);
  await card.getByRole("button", { name: "Save and connect" }).click();
  await expect(card.getByText("OK", { exact: true })).toBeVisible();
});

test("lets the owner correct only the user name of an account that never worked", async ({
  ownerPage,
}) => {
  await addAccount(ownerPage, { ...MAILBOX, username: "alise", label: "Test mailbox" });
  const card = ownerPage.getByRole("region", { name: "Test mailbox" });
  await expect(card.getByText("Sign-in refused")).toBeVisible();

  await card.getByRole("button", { name: "Edit user name or password" }).click();
  const name = card.getByLabel("Mail address or user name");
  await expect(name).toHaveValue("alise");
  await name.fill(MAILBOX.username);
  await card.getByRole("button", { name: "Save and connect" }).click();
  await expect(card.getByText("OK", { exact: true })).toBeVisible();
  await expect(card.getByRole("button", { name: "New password" })).toBeVisible();
});

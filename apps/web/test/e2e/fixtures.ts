import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { test as base, expect, type Page } from "@playwright/test";
import { buildApp, hashPassword } from "@inboxrove/api";
import { DestinationPolicy } from "@inboxrove/connector-imap";
import { createLogger } from "@inboxrove/core";
import { connectDatabase, migrateDatabase, provisionLocalOwner } from "@inboxrove/db";
import { startWorker } from "@inboxrove/worker";
import { preview } from "vite";
import { WEB_PORT, WEB_URL } from "./address.js";

const mongoUri = process.env.MONGO_URI ?? "mongodb://127.0.0.1:27017/?replicaSet=rs0";
const OWNER_PASSWORD = "fixture-password-1";
const WEB_ROOT = fileURLToPath(new URL("../..", import.meta.url));

/**
 * Starts the real API, the real worker and the built web app with an empty database. Only the
 * mail connection is different: it may use a local test server without TLS.
 */
export async function startInboxRove(): Promise<{ apiUrl: string; stop: () => Promise<void> }> {
  const connection = await connectDatabase(mongoUri, "inboxrove_e2e_test");
  await connection.db.dropDatabase();
  await migrateDatabase(connection.db);
  await provisionLocalOwner(connection, await hashPassword(OWNER_PASSWORD));

  const directory = await mkdtemp(join(tmpdir(), "inboxrove-e2e-"));
  const keys = new Map([[1, randomBytes(32)]]);
  const destinations = new DestinationPolicy({
    allowedHosts: ["127.0.0.1"],
    allowLoopbackForTests: true,
  });
  const logger = createLogger({ level: "error" });
  const api = await buildApp({
    connection,
    readKeys: () => keys,
    destinations,
    deletionLedgerPath: join(directory, "ledger.json"),
    sessionSecret: "s".repeat(32),
    ackTokenSecret: "a".repeat(32),
    allowedOrigins: [WEB_URL],
    phoneUrl: "https://phone.example.test",
    logger,
  });
  await api.listen({ host: "127.0.0.1", port: 0 });
  const { port } = api.server.address() as AddressInfo;
  const worker = startWorker({
    connection,
    readKeys: () => keys,
    logger,
    concurrency: 2,
    pollIntervalMs: 300_000,
    imap: { destinations, security: "plaintext-for-tests", timeoutMs: 5_000 },
  });
  const web = await preview({
    root: WEB_ROOT,
    preview: {
      port: WEB_PORT,
      strictPort: true,
      proxy: { "/api": `http://127.0.0.1:${port}` },
    },
  });

  const stop = async () => {
    await web.close();
    await worker.stop();
    await api.close();
    await connection.db.dropDatabase();
    await connection.close();
    await rm(directory, { recursive: true, force: true });
  };
  return { apiUrl: `http://127.0.0.1:${port}`, stop };
}

/** Each test starts with a new InboxRove, and with an owner who is signed in. */
export const test = base.extend<{ ownerPage: Page }>({
  ownerPage: async ({ page }, use) => {
    const { stop } = await startInboxRove();
    await signIn(page);
    await use(page);
    await stop();
  },
});

export async function signIn(page: Page): Promise<void> {
  await page.goto("/");
  await page.getByLabel("Password").fill(OWNER_PASSWORD);
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("navigation", { name: "Mailboxes" })).toBeVisible();
}

/** Adds an account on a local test server, and ends on the page with all accounts. */
export async function addAccount(
  page: Page,
  { port, username, password, label }: Record<"port" | "username" | "password" | "label", string>,
): Promise<void> {
  await page.goto("/accounts/new");
  await page.getByLabel("Provider").selectOption({ label: "Other mail server" });
  await page.getByLabel("IMAP server").fill("127.0.0.1");
  await page.getByLabel("Port").fill(port);
  await page.getByLabel("Mail address or user name").fill(username);
  await page.getByLabel("App password").fill(password);
  await page.getByLabel("Name in InboxRove (optional)").fill(label);
  await page.getByRole("button", { name: "Add the account" }).click();
  await expect(page.getByRole("heading", { name: "Accounts" })).toBeVisible();
}

export { expect } from "@playwright/test";

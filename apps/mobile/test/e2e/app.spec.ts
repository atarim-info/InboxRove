import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createLogger } from "@inboxrove/core";
import { buildBff } from "@inboxrove/mobile-bff";
import { ImapTestServer } from "@inboxrove/test-kit";
import { expect, test, type Browser, type Page } from "@playwright/test";
import { addAccount, signIn, startInboxRove } from "../../../web/test/e2e/fixtures.js";
import { PASSWORD, USER, mail } from "../../../web/test/e2e/test-mail.js";

const APP_URL = "https://app.example.test";
const DIST = fileURLToPath(new URL("../../dist", import.meta.url));
const TYPES: Record<string, string> = { js: "text/javascript", html: "text/html" };

/**
 * Opens the app in a page with the size of a phone. The app is the same as on Android, but the
 * key and the camera are from src/phone.web.ts. Both addresses exist only in this browser.
 */
async function openApp(browser: Browser, bffUrl: string): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 390, height: 800 } });
  await context.route(`${APP_URL}/**`, async (route) => {
    const { pathname } = new URL(route.request().url());
    const file = pathname === "/" ? "index.html" : pathname;
    const contentType = TYPES[file.split(".").at(-1) ?? ""] ?? "application/octet-stream";
    await route
      .fulfill({ contentType, body: await readFile(join(DIST, file)) })
      .catch(() => route.fulfill({ status: 404 }));
  });
  await context.route("https://phone.example.test/**", async (route) => {
    const request = route.request();
    const { pathname, search } = new URL(request.url());
    // Only a browser needs these. An Android app has no such rule, so the BFF does not send them.
    const headers = {
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "*",
      "access-control-allow-methods": "*",
    };
    if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
    const response = await route.fetch({ url: `${bffUrl}${pathname}${search}` });
    return route.fulfill({ response, headers: { ...response.headers(), ...headers } });
  });
  const page = await context.newPage();
  await page.goto(APP_URL);
  return page;
}

test("a phone connects, reads mail, sets a star, marks as seen, and is blocked", async ({
  page: web,
  browser,
}) => {
  const server = await ImapTestServer.start({ user: USER, password: PASSWORD });
  const { apiUrl, stop } = await startInboxRove();
  const bff = await buildBff({
    apiUrl,
    trustedProxies: [],
    logger: createLogger({ level: "error" }),
  });
  const bffUrl = await bff.listen({ host: "127.0.0.1", port: 0 });
  try {
    server.deliver([mail("First", 60, true)]);
    await signIn(web);
    await addAccount(web, {
      port: String(server.port),
      username: USER,
      password: PASSWORD,
      label: "Work",
    });
    await expect(web.getByRole("region", { name: "Work" }).getByText("OK")).toBeVisible();
    await web.getByRole("link", { name: "Phones" }).click();

    const app = await openApp(browser, bffUrl);
    const scan = async (text: string) => {
      await app.evaluate((code) => Object.assign(globalThis, { qrCodeForTest: code }), text);
      await app.getByRole("button", { name: "Scan the code" }).click();
    };
    await scan("https://evil.example.test/");
    await expect(app.getByRole("alert")).toContainText("not a code of InboxRove");

    const answer = web.waitForResponse("**/api/auth/pairing-codes");
    await web.getByRole("button", { name: "Connect a phone" }).click();
    const { url, code } = (await (await answer).json()) as { url: string; code: string };
    await scan(JSON.stringify({ v: 1, url, code }));
    await expect(app.getByRole("button", { name: /^Mailbox: All accounts/ })).toBeVisible();
    await expect(web.getByText('"Phone" is connected.')).toBeVisible();

    const first = app.getByRole("button", { name: /Ann Example: First/ });
    await expect(first).toBeVisible();
    server.deliver([mail("Second", 1, true)]);
    await app.getByRole("button", { name: /^Mailbox: All accounts/ }).click();
    await app.getByRole("button", { name: /^Work/ }).click();
    await expect(app.getByRole("button", { name: /^Mailbox: Work/ })).toBeVisible();
    await web.getByRole("link", { name: "Messages" }).click();
    await web.getByRole("button", { name: "Check mail" }).click();
    const second = app.getByRole("button", { name: /^New. Unread. Ann Example: Second/ });
    await expect(second).toBeVisible({ timeout: 40_000 });
    await app.getByRole("button", { name: "Mark as seen" }).click();
    await expect(app.getByText("1 new")).toBeHidden();

    await app.getByLabel("Search sender, recipient or subject").fill("second");
    await expect(first).toBeHidden();
    await app.getByRole("button", { name: /Ann Example: Second/ }).click();
    await expect(app.getByText("Text of Second")).toBeVisible();
    await expect(app.getByText(/shows no pictures/)).toBeVisible();
    await app.getByRole("switch", { name: "Important: Second" }).click();
    await expect(app.getByRole("switch", { name: "Important: Second" })).toBeChecked();
    await app.getByRole("button", { name: "Back" }).click();
    await app.getByLabel("Search sender, recipient or subject").fill("");
    await app.getByRole("checkbox", { name: "Important" }).click();
    await expect(first).toBeHidden();
    await expect(app.getByRole("button", { name: /Ann Example: Second/ })).toBeVisible();

    await web.getByRole("link", { name: "Phones" }).click();
    await web.getByRole("button", { name: "Block Phone" }).click();
    await web.getByRole("button", { name: "Yes, block" }).click();
    await expect(web.getByText("There are no phones yet.")).toBeVisible();
    await app.getByRole("checkbox", { name: "Important" }).click();
    await expect(app.getByRole("alert")).toContainText("no access any more");
    await expect(app.getByText("Second")).toBeHidden();
  } finally {
    await bff.close();
    await stop();
    await server.close();
  }
});

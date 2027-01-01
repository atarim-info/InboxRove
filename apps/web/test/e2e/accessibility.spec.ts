import { createRequire } from "node:module";
import { ImapTestServer } from "@inboxrove/test-kit";
import type { Page } from "@playwright/test";
import { addAccount, expect, test } from "./fixtures.js";
import { PASSWORD, USER, mail } from "./test-mail.js";

// The IBM Equal Access engine. It checks the rules of WCAG, the standard for accessible pages.
const ENGINE = createRequire(import.meta.url).resolve("accessibility-checker-engine/ace.js");

interface Finding {
  readonly ruleId: string;
  readonly value: readonly [level: string, result: string];
  readonly path: { readonly dom: string };
  readonly message: string;
}

/** Returns the certain violations. The engine also gives hints that need a person. */
async function findProblems(page: Page): Promise<string[]> {
  await page.addScriptTag({ path: ENGINE });
  const findings = await page.evaluate(async () => {
    const { ace } = window as unknown as {
      ace: {
        Checker: new () => {
          check(node: Document, rules: string[]): Promise<{ results: Finding[] }>;
        };
      };
    };
    return (await new ace.Checker().check(document, ["WCAG_2_2"])).results;
  });
  expect(findings.length, "the engine checked something").toBeGreaterThan(0);
  return findings
    .filter(({ value: [level, result] }) => level === "VIOLATION" && result === "FAIL")
    .map(({ ruleId, path, message }) => `${ruleId}: ${message} (${path.dom})`);
}

async function expectAccessible(page: Page): Promise<void> {
  for (const colorScheme of ["light", "dark"] as const) {
    await page.emulateMedia({ colorScheme });
    expect(await findProblems(page), `${page.url()} ${colorScheme}`).toEqual([]);
  }
  await page.emulateMedia({ colorScheme: null });
}

test("the check finds a problem", async ({ page }) => {
  await page.setContent(
    '<html lang="en"><title>x</title><main><input><p style="color: #aaa">Pale</p></main>',
  );
  const problems = (await findProblems(page)).join("\n");
  expect(problems).toContain("input_label_exists");
  expect(problems).toContain("text_contrast_sufficient");
});

for (const [name, width] of [
  ["wide", 1_280],
  ["narrow", 360],
] as const) {
  test(`each page is accessible on a ${name} screen`, async ({ ownerPage: page }) => {
    const server = await ImapTestServer.start({ user: USER, password: PASSWORD });
    try {
      await page.setViewportSize({ width, height: 800 });
      await expect(page.getByRole("link", { name: "Add an account" })).toBeVisible();
      await expectAccessible(page);
      await page.goto("/accounts/new");
      await expect(page.getByLabel("App password", { exact: true })).toBeVisible();
      await expectAccessible(page);

      await page.goto("/phones");
      await page.getByRole("button", { name: "Connect a phone" }).click();
      await expect(page.getByRole("img", { name: "QR code for your phone" })).toBeVisible();
      await expectAccessible(page);

      server.deliver([mail("First", 60, true)]);
      const account = { port: String(server.port), username: USER };
      await addAccount(page, { ...account, password: PASSWORD, label: "Work" });
      await addAccount(page, { ...account, password: "wrong-password", label: "Home" });
      const work = page.getByRole("region", { name: "Work" });
      const home = page.getByRole("region", { name: "Home" });
      await expect(home.getByText("Sign-in refused")).toBeVisible();
      await page.getByRole("button", { name: /^Work/ }).click();
      await expect(work.getByText("OK", { exact: true })).toBeVisible();
      await expect(home).toBeHidden();
      await work.getByRole("button", { name: "Disconnect" }).click();
      await expectAccessible(page);

      server.deliver([mail("Second", 1, true)]);
      await page.goto("/");
      await page.getByRole("button", { name: "Check mail" }).click();
      const list = page.getByRole("region", { name: "Messages" });
      await expect(list.getByRole("listitem")).toHaveCount(2);
      await list.getByRole("button").first().click();
      await expectAccessible(page);
      // Nothing is wider than the screen.
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      );
      expect(overflow).toBe(0);

      await page.getByRole("button", { name: "Sign out" }).click();
      await expect(page.getByLabel("Password")).toBeVisible();
      await expectAccessible(page);
    } finally {
      await server.close();
    }
  });
}

test("the owner can do everything with the keyboard", async ({ ownerPage: page }) => {
  const server = await ImapTestServer.start({ user: USER, password: PASSWORD });
  try {
    server.deliver([mail("First", 60, true), mail("Second", 1, true)]);
    const account = { port: String(server.port), username: USER, password: PASSWORD };
    await addAccount(page, { ...account, label: "Work" });
    const work = page.getByRole("region", { name: "Work" });
    await expect(work.getByText("OK", { exact: true })).toBeVisible();
    await page.goto("/");
    const list = page.getByRole("region", { name: "Messages" });
    await expect(list.getByRole("listitem")).toHaveCount(2);

    const focused = page.locator(":focus");
    const tabTo = async (name: RegExp) => {
      for (let i = 0; i < 30; i += 1) {
        await page.keyboard.press("Tab");
        const text = `${await focused.getAttribute("aria-label")} ${await focused.textContent()}`;
        if (name.test(text)) return;
      }
      throw new Error(`Tab does not reach ${name.source}`);
    };
    await tabTo(/^null Work/);
    expect(await focused.evaluate((element) => getComputedStyle(element).outlineStyle)).toBe(
      "solid",
    );
    await page.keyboard.press("Enter");
    await tabTo(/^Search/);
    await page.keyboard.type("second");
    await expect(list.getByRole("listitem")).toHaveCount(1);
    await tabTo(/Second/);
    await page.keyboard.press("Enter");
    const details = page.getByRole("region", { name: "Mail details" });
    await expect(details.getByText("Text of Second")).toBeVisible();
    await tabTo(/^Height of the details/);
    const height = (await details.boundingBox())?.height ?? 0;
    await page.keyboard.press("ArrowUp");
    await expect.poll(async () => (await details.boundingBox())?.height).toBeGreaterThan(height);
  } finally {
    await server.close();
  }
});

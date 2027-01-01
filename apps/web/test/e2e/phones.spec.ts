import { generateKeyPairSync } from "node:crypto";
import { WEB_URL } from "./address.js";
import { expect, test } from "./fixtures.js";

test("connects a phone with a code, and blocks it", async ({ ownerPage: page }) => {
  await page.getByRole("link", { name: "Phones" }).click();
  await expect(page.getByText("There are no phones yet.")).toBeVisible();
  const answer = page.waitForResponse("**/api/auth/pairing-codes");
  await page.getByRole("button", { name: "Connect a phone" }).click();
  const { code } = (await (await answer).json()) as { code: string };
  const qrCode = page.getByRole("img", { name: "QR code for your phone" });
  await expect(qrCode).toBeVisible();

  const { publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const connected = await fetch(`${WEB_URL}/api/auth/devices`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      code,
      name: "Test phone",
      publicKey: publicKey.export({ format: "der", type: "spki" }).toString("base64url"),
    }),
  });
  expect(connected.status).toBe(201);

  await expect(page.getByText('"Test phone" is connected.')).toBeVisible();
  await expect(qrCode).toBeHidden();
  await page.getByRole("button", { name: "Block Test phone" }).click();
  await page.getByRole("button", { name: "Yes, block" }).click();
  await expect(page.getByText("There are no phones yet.")).toBeVisible();
});

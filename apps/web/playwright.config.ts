import { defineConfig, devices } from "@playwright/test";
import { WEB_URL } from "./test/e2e/address.js";

export default defineConfig({
  testDir: "..",
  testMatch: ["web/test/e2e/*.spec.ts", "mobile/test/e2e/*.spec.ts"],
  outputDir: "test-results",
  // All tests use one server on one port.
  workers: 1,
  forbidOnly: true,
  timeout: 60_000,
  expect: { timeout: 20_000 },
  reporter: "list",
  use: { ...devices["Desktop Chrome"], baseURL: WEB_URL, trace: "retain-on-failure" },
});

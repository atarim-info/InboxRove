import { describe, expect, it } from "vitest";
import {
  DEV_SEED_ACCOUNTS,
  WORKSPACE_PACKAGE,
  buildSeedMessagesForAccount,
  formatRfc822Message,
} from "../src/index.js";

describe("@inboxrove/test-kit", () => {
  it("exports its workspace package identifier", () => {
    expect(WORKSPACE_PACKAGE).toBe("@inboxrove/test-kit");
  });

  it("builds 50 seed messages including malformed and encoded headers", () => {
    const account = DEV_SEED_ACCOUNTS[0];
    expect(account).toBeDefined();
    if (!account) return;

    const messages = buildSeedMessagesForAccount(account, 50);
    expect(messages).toHaveLength(50);
    expect(messages.some((m) => m.subject.includes("=?UTF-8?B?"))).toBe(true);
    expect(messages.some((m) => m.subject.includes("=?ISO-8859-1?Q?"))).toBe(true);
    expect(messages.some((m) => m.dateHeader === undefined)).toBe(true);
    expect(messages.some((m) => m.dateHeader?.includes("Not-A-Valid-Date"))).toBe(true);
    expect(messages.some((m) => m.subject.includes("<script>"))).toBe(true);

    const first = messages[0];
    expect(first).toBeDefined();
    if (!first) return;
    const raw = formatRfc822Message(first);
    expect(raw).toContain("Message-ID:");
  });
});

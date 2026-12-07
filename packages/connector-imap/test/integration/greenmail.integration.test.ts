import process from "node:process";
import { describe, expect, it } from "vitest";
import { DEV_SEED_ACCOUNTS, runReadOnlyImapSmoke } from "../../../test-kit/src/index.js";

const imapHost = process.env.GREENMAIL_HOST ?? "127.0.0.1";
const imapPort = Number(process.env.GREENMAIL_IMAP_PORT ?? "3143");

describe("GreenMail IMAP smoke integration", () => {
  it("connects with EXAMINE and BODY.PEEK without setting \\Seen on seeded INBOX", async () => {
    const account = DEV_SEED_ACCOUNTS[0];
    expect(account).toBeDefined();
    if (!account) return;

    const first = await runReadOnlyImapSmoke({
      host: imapHost,
      port: imapPort,
      user: account.imapUser,
      password: account.password,
    });

    expect(first.exists).toBeGreaterThanOrEqual(50);
    expect(first.uids.length).toBeGreaterThanOrEqual(50);
    expect(first.fetchedHeaders.length).toBe(10);
    expect(first.seenCount).toBe(0);
    expect(first.commandsSent).toContain("EXAMINE INBOX");
    expect(first.commandsSent.some((c) => c.includes("BODY.PEEK"))).toBe(true);

    // Re-check to prove the first read did not set \Seen.
    const second = await runReadOnlyImapSmoke({
      host: imapHost,
      port: imapPort,
      user: account.imapUser,
      password: account.password,
    });
    expect(second.seenCount).toBe(0);
  });
});

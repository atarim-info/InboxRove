import process from "node:process";
import { describe, expect, it } from "vitest";
import { DEV_SEED_ACCOUNTS, runReadOnlyImapSmoke } from "../../../test-kit/src/index.js";
import { DestinationPolicy, createReadOnlyImapClient } from "../../src/index.js";

const host = process.env.GREENMAIL_HOST ?? "127.0.0.1";
const port = Number(process.env.GREENMAIL_IMAP_PORT ?? "3143");

describe("Read-only IMAP client with the test mail server", () => {
  it("reads headers and snippets, and changes no \\Seen flag", async () => {
    const account = DEV_SEED_ACCOUNTS[1];
    if (!account) throw new Error("The test kit has no second seed account");
    const login = { host, port, user: account.imapUser, password: account.password };
    const destinations = new DestinationPolicy({
      allowedHosts: [host],
      allowLoopbackForTests: true,
    });
    const client = createReadOnlyImapClient({
      ...login,
      security: "plaintext-for-tests",
      destinations,
    });

    await client.connect();
    let count = 0;
    try {
      await client.openInbox();
      const uids = await client.search({ all: true }, { uid: true });
      if (!uids) throw new Error("The search failed");
      const query = {
        flags: true,
        internalDate: true,
        envelope: true,
        size: true,
        headers: ["DATE", "FROM", "TO", "SUBJECT", "MESSAGE-ID"],
        bodyParts: [{ key: "TEXT", start: 0, maxLength: 2048 }],
      };
      for await (const message of client.fetch(uids, query, { uid: true })) {
        count += 1;
        expect(message.headers?.toString("latin1")).toMatch(/^Subject: /im);
        expect(message.bodyParts?.get("text")?.length).toBeGreaterThan(0);
      }
    } finally {
      await client.logout();
    }

    expect(count).toBeGreaterThanOrEqual(50);
    // This server has no NAMESPACE, so ImapFlow tried LIST after the login.
    expect(client.refusals.map((error) => error.message)).toEqual([
      "The IMAP command guard refused a command: LIST",
    ]);
    expect(client.trace).toContain("EXAMINE");
    expect((await runReadOnlyImapSmoke(login)).seenCount).toBe(0);
  });
});

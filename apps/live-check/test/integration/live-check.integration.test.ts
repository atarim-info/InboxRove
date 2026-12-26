import process from "node:process";
import { connectDatabase } from "@inboxrove/db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DestinationPolicy } from "../../../../packages/connector-imap/src/index.js";
import { DEV_SEED_ACCOUNTS, ImapTestServer } from "../../../../packages/test-kit/src/index.js";
import { DATABASE_NAME, checkMailbox } from "../../src/live-check.js";

const mongoUri = process.env.MONGO_URI ?? "mongodb://127.0.0.1:27017/?replicaSet=rs0";
const USER = "owner@example.test";
const PASSWORD = "fake-live-check-password";

const mail = (subject: string) => ({
  headers: `From: a@example.test\r\nTo: ${USER}\r\nSubject: ${subject}`,
  body: "Text",
  receivedAt: new Date(),
  unread: true,
});

describe("checkMailbox", () => {
  let server: ImapTestServer;

  const check = (imap: { port: number; user: string; password: string }) =>
    checkMailbox({
      mongoUri,
      imap: {
        ...imap,
        host: "127.0.0.1",
        security: "plaintext-for-tests",
        timeoutMs: 5_000,
        destinations: new DestinationPolicy({
          allowedHosts: ["127.0.0.1"],
          allowLoopbackForTests: true,
        }),
      },
    });
  const checkTestServer = () => check({ port: server.port, user: USER, password: PASSWORD });

  beforeEach(async () => {
    server = await ImapTestServer.start({ user: USER, password: PASSWORD });
    server.deliver([mail("Private subject 1"), mail("Private subject 2")]);
  });
  afterEach(() => server.close());

  it("passes with the GreenMail server, and does all steps", async () => {
    const account = DEV_SEED_ACCOUNTS[0];
    if (!account) throw new Error("There is no test account");
    const report = await check({ port: 3143, user: account.imapUser, password: account.password });
    expect(report).toMatchObject({ passed: true, problems: [] });
    expect(report.inboxMessages).toBeGreaterThanOrEqual(50);
    expect(report.completedSteps).toEqual([
      "snapshot before",
      "connect",
      "first sync",
      "second sync",
      "message details",
      "disconnect",
      "snapshot after",
    ]);
  });

  it("reports the commands of the worker, but no private data, and removes its database", async () => {
    const report = await checkTestServer();
    expect(report).toMatchObject({ passed: true, problems: [], folders: ["INBOX"] });
    expect(report.commands.some((line) => line.includes("BODY.PEEK[TEXT]"))).toBe(true);
    expect(JSON.stringify(report)).not.toMatch(/owner@|Private|fake-live/);

    const connection = await connectDatabase(mongoUri, DATABASE_NAME);
    expect(await connection.db.listCollections().toArray()).toEqual([]);
    await connection.close();
  });

  it("fails when a flag changes during the check", async () => {
    let examineCount = 0;
    server.beforeCommand = (command) => {
      if (!command.startsWith("EXAMINE")) return;
      examineCount += 1;
      if (examineCount === 2) server.setUnread(1, false);
    };
    expect(await checkTestServer()).toMatchObject({
      passed: false,
      problems: ["Messages with different flags: 1.", "Folder INBOX: unseen was 2 and is now 1."],
    });
  });

  it("compares the mailbox also when a step fails", async () => {
    let isFirst = true;
    server.beforeCommand = (command) => {
      if (command === "LOGOUT" && isFirst) {
        isFirst = false;
        server.refuse = "UID SEARCH";
        server.remove(1);
      }
    };
    const report = await checkTestServer();
    expect(report.problems[0]).toMatch(/^The sync failed: /);
    expect(report.problems).toContain("Messages that are not in the Inbox now: 1.");
  });
});

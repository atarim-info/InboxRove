import { describe, expect, it } from "vitest";
import { ConnectorError, type PageRequest, type SyncPage } from "../src/index.js";
import {
  FakeImapConnector,
  fakeHarness,
  findForbiddenImapCommands,
  runConformance,
} from "../src/testing/index.js";

/** Runs the suite against a fake with one defect. Returns the failures as one text. */
async function failuresOf(broken: typeof FakeImapConnector): Promise<string> {
  const { failures } = await runConformance(fakeHarness(broken));
  return failures.map(({ name, reason }) => `${name}: ${reason}`).join("\n");
}

describe("connector conformance suite", () => {
  it("passes for the fake connector", async () => {
    const report = await runConformance(fakeHarness());
    expect(report.failures).toEqual([]);
    expect(report.passed.length).toBeGreaterThan(15);
  });

  it("can run one group", async () => {
    const report = await runConformance(fakeHarness(), ["connection"]);
    expect(report.failures).toEqual([]);
    expect(report.passed.every((name) => name.startsWith("connection: "))).toBe(true);
  });

  it.each(["STORE 1 +FLAGS (\\Seen)", "SELECT INBOX", "UID FETCH 1 (BODY[TEXT])"])(
    "fails for a connector that sends %s",
    async (command) => {
      class Broken extends FakeImapConnector {
        protected override async openInbox(): Promise<void> {
          await super.openInbox();
          await this.send(command);
        }
      }
      expect(await failuresOf(Broken)).toContain(`forbidden commands: ${command}`);
    },
  );

  it("fails for a connector that writes the password to the trace", async () => {
    class Broken extends FakeImapConnector {
      protected override loginTrace(): string {
        return `LOGIN alice ${this.secret}`;
      }
    }
    expect(await failuresOf(Broken)).toContain("the trace has the secret");
  });

  it("fails for a connector that does not report removals", async () => {
    class Broken extends FakeImapConnector {
      override async readPage(request: PageRequest): Promise<SyncPage> {
        return { ...(await super.readPage(request)), removals: [] };
      }
    }
    expect(await failuresOf(Broken)).toContain("finds a removal one time");
  });

  it("fails for a connector that ignores a new source epoch", async () => {
    class Broken extends FakeImapConnector {
      protected override checkEpoch(): void {
        // The defect: no check.
      }
    }
    expect(await failuresOf(Broken)).toContain("refuses the cursor after a new source epoch");
  });

  it("fails for a connector that returns a very long field", async () => {
    class Broken extends FakeImapConnector {
      protected override clean(text: string): string {
        return text;
      }
    }
    expect(await failuresOf(Broken)).toContain("returns a safe row for a malformed header");
  });

  it("fails for a connector with the wrong timeout error", async () => {
    class Broken extends FakeImapConnector {
      override async readPage(request: PageRequest): Promise<SyncPage> {
        try {
          return await super.readPage(request);
        } catch {
          throw new ConnectorError("unavailable");
        }
      }
    }
    expect(await failuresOf(Broken)).toContain("stops with a timeout");
  });

  it("fails for a connector that records no commands", async () => {
    class Broken extends FakeImapConnector {
      protected override record(): void {
        // The defect: no trace.
      }
    }
    expect(await failuresOf(Broken)).toContain("the connector recorded no command");
  });
});

describe("findForbiddenImapCommands", () => {
  it("permits the read-only commands", () => {
    const trace = [
      "CAPABILITY",
      'ID ("name" "InboxRove")',
      "LOGIN <redacted>",
      "NAMESPACE",
      "EXAMINE INBOX",
      "UID SEARCH SINCE 1-Nov-2026",
      "UID FETCH 1:* FLAGS",
      "UID FETCH 1,3:4 (UID FLAGS INTERNALDATE RFC822.SIZE ENVELOPE X-GM-MSGID BODY.PEEK[HEADER.FIELDS (DATE MESSAGE-ID)] BODY.PEEK[TEXT]<0.2048>)",
      "uid fetch 7 BODY.PEEK[1]<0.2048>",
      "CLOSE",
      "NOOP",
      "LOGOUT",
    ];
    expect(findForbiddenImapCommands(trace)).toEqual([]);
  });

  it.each([
    "SELECT INBOX",
    "STORE 1 +FLAGS (\\Seen)",
    "UID STORE 1 +FLAGS (\\Seen)",
    "UID COPY 1 Trash",
    "UID MOVE 1 Trash",
    "UID EXPUNGE 1",
    "EXPUNGE",
    "APPEND INBOX {3}",
    "DELETE a",
    "CREATE a",
    "RENAME a b",
    "SUBSCRIBE a",
    "UNSUBSCRIBE a",
    'LIST "" ""',
    "IDLE",
    "COMPRESS DEFLATE",
    "FETCH 1 FLAGS",
    "UID FETCH 1 BODY[]",
    "UID FETCH 1 (FLAGS BODY[HEADER.FIELDS (DATE)])",
    "UID FETCH 1 RFC822",
    "UID FETCH 1 (UID RFC822.TEXT)",
    "UID FETCH 1 BODY.PEEK[]",
    "UID FETCH 1 BODY.PEEK[TEXT]",
    "UID FETCH 1 BODY.PEEK[TEXT]<0.4096>",
    "NOOP\r\nA1 EXPUNGE",
    "CLOSE",
    "",
  ])("refuses %j", (command) => {
    expect(findForbiddenImapCommands([command])).toEqual([command]);
  });

  it("refuses CLOSE after SELECT, and a second CLOSE", () => {
    expect(findForbiddenImapCommands(["SELECT INBOX", "CLOSE"])).toEqual(["SELECT INBOX", "CLOSE"]);
    expect(findForbiddenImapCommands(["EXAMINE INBOX", "CLOSE", "CLOSE"])).toEqual(["CLOSE"]);
  });
});

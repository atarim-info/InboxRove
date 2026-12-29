import assert from "node:assert/strict";
import {
  FIELD_LIMITS,
  MAX_PAGE_ROWS,
  type MailConnector,
  type MessageRow,
  type PageRequest,
  type SyncPage,
} from "../connector.js";
import { ConnectorError, type ConnectorErrorCode } from "../errors.js";

export interface TestMail {
  /** Raw header lines with CRLF between them. Each character is one byte. */
  readonly headers: string;
  readonly body: string;
  readonly receivedAt: Date;
  readonly unread: boolean;
}

/** One empty test mailbox. The suite changes it directly, not through the connector. */
export interface ConformanceMailbox {
  /** The correct password or token. The suite checks that no error or trace contains it. */
  readonly secret: string;
  /**
   * Makes a connector for this mailbox. Without an argument, it uses the correct secret.
   * Give it a network time limit of one second or less, so that the suite stays fast.
   */
  connect(secret?: string): MailConnector;
  /** Puts messages in the Inbox. Returns their source keys in the same order. */
  deliver(mails: readonly TestMail[]): Promise<readonly string[]>;
  setUnread(sourceKey: string, unread: boolean): Promise<void>;
  remove(sourceKey: string): Promise<void>;
  /** Makes all earlier cursors invalid, for example with a new UIDVALIDITY value. */
  startNewEpoch(): Promise<void>;
  /** A silent server accepts connections and commands, but it does not reply. */
  setSilent(silent: boolean): Promise<void>;
  /** Every command that the connectors of this mailbox sent, with the secrets removed. */
  trace(): readonly string[];
  close(): Promise<void>;
}

export interface ConformanceHarness {
  openMailbox(): Promise<ConformanceMailbox>;
  /** Returns the commands that are not on the read-only list of the provider. */
  findForbidden(trace: readonly string[]): readonly string[];
}

export type ConformanceGroup = "connection" | "baseline" | "incremental";

export interface ConformanceReport {
  readonly passed: readonly string[];
  readonly failures: readonly { readonly name: string; readonly reason: string }[];
}

interface Check {
  readonly group: ConformanceGroup;
  readonly name: string;
  readonly run: (mailbox: ConformanceMailbox) => Promise<void>;
}

const WINDOW = { days: 30 };
const CAP = 1_000;
const CHECK_LIMIT_MS = 10_000;
const HOUR_MS = 3_600_000;
const WRONG_SECRET = "conformance-wrong-secret";

// ESLint no-control-regex refuses a literal range, so this uses the Unicode category.
const CONTROL_CHARACTER = /\p{Cc}/u;

function hoursAgo(hours: number): Date {
  const now = Date.now();
  // IMAP dates have no milliseconds.
  return new Date(now - (now % 1_000) - hours * HOUR_MS);
}

function mail(label: string, receivedAt: Date, unread = true): TestMail {
  return {
    headers: [
      `From: Sender ${label} <sender@sender.test>`,
      "To: owner@example.test",
      `Subject: Subject ${label}`,
      `Date: ${receivedAt.toUTCString().replace("GMT", "+0000")}`,
      `Message-ID: <${label}@example.test>`,
    ].join("\r\n"),
    body: `Body ${label}. ${"word ".repeat(200)}`,
    receivedAt,
    unread,
  };
}

/** `count` messages, one minute apart. The first one is the oldest. */
function mails(count: number, prefix: string): TestMail[] {
  const newest = hoursAgo(1).getTime();
  return Array.from({ length: count }, (_, index) =>
    mail(`${prefix}-${index}`, new Date(newest - (count - index) * 60_000)),
  );
}

interface Pass {
  readonly rows: ReadonlyMap<string, MessageRow>;
  readonly removals: ReadonlySet<string>;
  readonly cursor: string;
  readonly epoch: string;
  readonly truncated: boolean;
}

function checkRow(row: MessageRow): void {
  assert.ok(row.sourceKey, "a row has no source key");
  assert.ok(!Number.isNaN(row.receivedAt.getTime()), "a row has an invalid date");
  for (const [field, limit] of Object.entries(FIELD_LIMITS)) {
    const value = row[field as keyof typeof FIELD_LIMITS];
    if (value === undefined) continue;
    assert.ok(value.length <= limit, `the field ${field} is longer than ${limit}`);
    assert.ok(!CONTROL_CHARACTER.test(value), `the field ${field} has a control character`);
  }
}

/** Reads pages until the pass is complete. `connectorFor` can give a new connector per page. */
async function readPass(first: PageRequest, connectorFor: () => MailConnector): Promise<Pass> {
  const rows = new Map<string, MessageRow>();
  const removals = new Set<string>();
  let epoch: string | undefined;
  let request = first;
  for (;;) {
    const page: SyncPage = await connectorFor().readPage(request);
    const size = page.upserts.length + page.removals.length;
    assert.ok(size <= MAX_PAGE_ROWS, `a page has ${size} rows, more than ${MAX_PAGE_ROWS}`);
    epoch ??= page.sourceEpoch;
    assert.equal(page.sourceEpoch, epoch, "the source epoch changed during one pass");
    for (const row of page.upserts) {
      checkRow(row);
      assert.ok(!rows.has(row.sourceKey), "one pass returned the same message two times");
      rows.set(row.sourceKey, row);
    }
    for (const key of page.removals) removals.add(key);
    if (page.completedCursor !== undefined) {
      assert.equal(page.continuation, undefined, "a page has a continuation and a cursor");
      return { rows, removals, epoch, cursor: page.completedCursor, truncated: page.truncated };
    }
    request = { kind: "continuation", continuation: page.continuation };
  }
}

async function baseline(connector: MailConnector, cap = CAP): Promise<Pass> {
  const session = await connector.beginBaseline(WINDOW, cap);
  const pass = await readPass({ kind: "baseline", session }, () => connector);
  assert.equal(pass.epoch, session.sourceEpoch, "the session and the pages have other epochs");
  return pass;
}

function incremental(connector: MailConnector, cursor: string): Promise<Pass> {
  return readPass({ kind: "cursor", cursor }, () => connector);
}

function assertKeys(actual: Iterable<string>, expected: readonly string[], message: string): void {
  assert.deepEqual([...actual].sort(), [...expected].sort(), message);
}

function at(keys: readonly string[], index: number): string {
  const key = keys.at(index);
  assert.ok(key !== undefined, "the harness returned too few source keys");
  return key;
}

async function assertRejects(
  call: Promise<unknown>,
  code: ConnectorErrorCode,
  secret: string,
): Promise<void> {
  const error: unknown = await call.then(
    () => undefined,
    (reason: unknown) => reason,
  );
  assert.ok(error instanceof ConnectorError, `expected a ConnectorError with the code ${code}`);
  assert.equal(error.code, code);
  assert.ok(!`${error.stack} ${String(error.cause)}`.includes(secret), "an error has the secret");
}

const CHECKS: readonly Check[] = [
  {
    group: "connection",
    name: "declares its capabilities",
    run: async (mailbox) => {
      const { authenticationModes, metadataFields } = mailbox.connect().capabilities();
      assert.ok(authenticationModes.length > 0, "there is no authentication mode");
      for (const field of ["from", "to", "subject", "receivedAt", "unread"] as const) {
        assert.ok(metadataFields.includes(field), `the field ${field} is necessary`);
      }
    },
  },
  {
    group: "connection",
    name: "accepts the correct secret",
    run: async (mailbox) => {
      assert.deepEqual(await mailbox.connect().testConnection(), { status: "supported" });
    },
  },
  {
    group: "connection",
    name: "reports a wrong secret without showing it",
    run: async (mailbox) => {
      const result = await mailbox.connect(WRONG_SECRET).testConnection();
      assert.deepEqual(result, { status: "authRequired", code: "auth_failed" });
    },
  },
  {
    group: "connection",
    name: "reports a timeout when the server is silent",
    run: async (mailbox) => {
      await mailbox.setSilent(true);
      const result = await mailbox.connect().testConnection();
      assert.deepEqual(result, { status: "unavailable", code: "timeout" });
    },
  },
  {
    group: "connection",
    name: "closes two times, and before it opened a connection",
    run: async (mailbox) => {
      const connector = mailbox.connect();
      await connector.closeOrCancel();
      await connector.closeOrCancel();
    },
  },
  {
    group: "baseline",
    name: "reads an empty Inbox",
    run: async (mailbox) => {
      const pass = await baseline(mailbox.connect());
      assert.equal(pass.rows.size, 0);
      assert.equal(pass.truncated, false);
    },
  },
  {
    group: "baseline",
    name: "reads every message in the window, in pages",
    run: async (mailbox) => {
      const sent = mails(MAX_PAGE_ROWS * 2 + 30, "page");
      const keys = await mailbox.deliver(sent);
      const pass = await baseline(mailbox.connect());
      assertKeys(pass.rows.keys(), keys, "the baseline has other messages than the Inbox");
      assert.equal(pass.truncated, false);
    },
  },
  {
    group: "baseline",
    name: "fills the fields of a row",
    run: async (mailbox) => {
      const receivedAt = hoursAgo(5);
      const [unreadKey, readKey] = await mailbox.deliver([
        mail("unread", receivedAt),
        mail("read", receivedAt, false),
      ]);
      const connector = mailbox.connect();
      const { metadataFields } = connector.capabilities();
      const { rows } = await baseline(connector);
      const row = rows.get(unreadKey ?? "");
      assert.ok(row, "the unread message is missing");
      assert.match(row.from, /Sender unread/);
      assert.match(row.to, /owner@example\.test/);
      assert.equal(row.subject, "Subject unread");
      assert.equal(row.receivedAt.getTime(), receivedAt.getTime());
      assert.equal(row.dateIsFallback, false);
      assert.equal(row.unread, true);
      assert.equal(rows.get(readKey ?? "")?.unread, false);
      if (metadataFields.includes("snippet")) assert.match(row.snippet ?? "", /^Body unread\./);
      else assert.equal(row.snippet, undefined, "snippet is not in the capabilities");
      if (metadataFields.includes("messageId")) assert.match(row.messageId ?? "", /unread@/);
      else assert.equal(row.messageId, undefined, "messageId is not in the capabilities");
    },
  },
  {
    group: "baseline",
    name: "leaves out messages that are older than the window",
    run: async (mailbox) => {
      const keys = await mailbox.deliver([
        mail("old", hoursAgo((WINDOW.days + 5) * 24)),
        mail("recent", hoursAgo(24)),
      ]);
      const pass = await baseline(mailbox.connect());
      assertKeys(pass.rows.keys(), [at(keys, 1)], "the window is not correct");
    },
  },
  {
    group: "baseline",
    name: "keeps the newest messages and reports the truncation",
    run: async (mailbox) => {
      const keys = await mailbox.deliver(mails(30, "cap"));
      const pass = await baseline(mailbox.connect(), 20);
      assertKeys(pass.rows.keys(), keys.slice(-20), "the cap did not keep the newest messages");
      assert.equal(pass.truncated, true);
    },
  },
  {
    group: "baseline",
    name: "does not lose a message that arrives during the baseline",
    run: async (mailbox) => {
      const before = await mailbox.deliver(mails(MAX_PAGE_ROWS + 10, "before"));
      const connector = mailbox.connect();
      const session = await connector.beginBaseline(WINDOW, CAP);
      const during = await mailbox.deliver([mail("during", hoursAgo(0))]);
      const first = await readPass({ kind: "baseline", session }, () => connector);
      const second = await incremental(connector, first.cursor);
      assertKeys(
        new Set([...first.rows.keys(), ...second.rows.keys()]),
        [...before, ...during],
        "a message is missing",
      );
    },
  },
  {
    group: "baseline",
    name: "continues with a stored value in a new connector",
    run: async (mailbox) => {
      const keys = await mailbox.deliver(mails(MAX_PAGE_ROWS * 2 + 10, "resume"));
      const session = await mailbox.connect().beginBaseline(WINDOW, CAP);
      const pass = await readPass({ kind: "baseline", session }, () => mailbox.connect());
      assertKeys(pass.rows.keys(), keys, "the continued baseline is not complete");
    },
  },
  {
    group: "baseline",
    name: "returns a safe row for a malformed header",
    run: async (mailbox) => {
      const receivedAt = hoursAgo(2);
      const headers = [
        "X-Empty: yes",
        "From: =?x-unknown?Q?bad=ZZ?= <a@sender.test>\r\nSubject: =?UTF-8?B?%%%?=",
        `From: a@sender.test\r\nSubject: ${"long ".repeat(180)}`,
        "From: a@sender.test\r\nSubject: bell\u0007 escape\u001b[31m end",
        "From: a@sender.test\r\nSubject: raw \u00ff\u00fe bytes",
        `From: a@sender.test\r\nTo: ${Array.from({ length: 60 }, (_, i) => `person${i}@example.test`).join(",\r\n ")}`,
        "From: a@sender.test\r\nSubject: date\r\nDate: Not-A-Date 99 XYZ",
        "From a line without a colon\r\nSubject: after",
      ];
      const keys = await mailbox.deliver(
        headers.map((lines) => ({ headers: lines, body: "text", receivedAt, unread: true })),
      );
      // readPass() checks the limits, the dates and the control characters of each row.
      const pass = await baseline(mailbox.connect());
      assertKeys(pass.rows.keys(), keys, "a message with a malformed header is missing");
    },
  },
  {
    group: "baseline",
    name: "reads the full text of one message, and does not mark it as read",
    run: async (mailbox) => {
      const lines = Array.from({ length: 2_000 }, (_, index) => `Line ${index} of the text`);
      const long = { ...mail("long", hoursAgo(1)), body: lines.join("\r\n") };
      const keys = await mailbox.deliver([mail("other", hoursAgo(2)), long]);
      const connector = mailbox.connect();
      const { epoch } = await baseline(connector);
      const source = { sourceKey: at(keys, 1), sourceEpoch: epoch };
      const answer = await mailbox.connect().readText(source);
      assert.deepEqual(answer, { text: lines.join("\n"), isCut: false, links: [] });
      const { rows } = await baseline(connector);
      assert.equal(rows.get(source.sourceKey)?.unread, true, "the message is read now");
      await mailbox.remove(source.sourceKey);
      assert.equal(await mailbox.connect().readText(source), undefined);
    },
  },
  {
    group: "incremental",
    name: "finds no change when there is none",
    run: async (mailbox) => {
      const keys = await mailbox.deliver(mails(5, "same"));
      const connector = mailbox.connect();
      const first = await baseline(connector);
      const second = await incremental(connector, first.cursor);
      assert.equal(second.epoch, first.epoch);
      assert.equal(second.removals.size, 0);
      for (const key of second.rows.keys()) assert.ok(keys.includes(key), "an unknown message");
    },
  },
  {
    group: "incremental",
    name: "finds new messages, in pages",
    run: async (mailbox) => {
      await mailbox.deliver(mails(5, "first"));
      const connector = mailbox.connect();
      const first = await baseline(connector);
      const added = await mailbox.deliver(mails(MAX_PAGE_ROWS + 20, "added"));
      const second = await incremental(connector, first.cursor);
      for (const key of added) assert.ok(second.rows.has(key), "a new message is missing");
    },
  },
  {
    group: "incremental",
    name: "finds a change of the unread flag",
    run: async (mailbox) => {
      const keys = await mailbox.deliver(mails(3, "flag"));
      const connector = mailbox.connect();
      const first = await baseline(connector);
      await mailbox.setUnread(at(keys, 1), false);
      const second = await incremental(connector, first.cursor);
      assert.equal(second.rows.get(at(keys, 1))?.unread, false);
    },
  },
  {
    group: "incremental",
    name: "finds a removal one time",
    run: async (mailbox) => {
      const keys = await mailbox.deliver(mails(3, "remove"));
      const connector = mailbox.connect();
      const first = await baseline(connector);
      await mailbox.remove(at(keys, 0));
      const second = await incremental(connector, first.cursor);
      assertKeys(second.removals, [at(keys, 0)], "the removals are not correct");
      assert.ok(!second.rows.has(at(keys, 0)), "a removed message is also an upsert");
      const third = await incremental(connector, second.cursor);
      assert.equal(third.removals.size, 0, "the next pass reports the removal again");
    },
  },
  {
    group: "incremental",
    name: "refuses the cursor after a new source epoch",
    run: async (mailbox) => {
      await mailbox.deliver(mails(3, "epoch"));
      const connector = mailbox.connect();
      const first = await baseline(connector);
      await mailbox.startNewEpoch();
      const call = connector.readPage({ kind: "cursor", cursor: first.cursor });
      await assertRejects(call, "cursor_invalid", mailbox.secret);
      const again = await baseline(mailbox.connect());
      assert.notEqual(again.epoch, first.epoch, "the new baseline has the old epoch");
      assert.equal(again.rows.size, 3);
    },
  },
  {
    group: "incremental",
    name: "stops with a timeout, and the same cursor works later",
    run: async (mailbox) => {
      await mailbox.deliver(mails(3, "silent"));
      const first = await baseline(mailbox.connect());
      const added = await mailbox.deliver([mail("late", hoursAgo(0))]);
      await mailbox.setSilent(true);
      const call = mailbox.connect().readPage({ kind: "cursor", cursor: first.cursor });
      await assertRejects(call, "timeout", mailbox.secret);
      await mailbox.setSilent(false);
      const second = await incremental(mailbox.connect(), first.cursor);
      assert.ok(second.rows.has(at(added, 0)), "the message after the timeout is missing");
    },
  },
  {
    group: "incremental",
    name: "stops an active call when it is cancelled",
    run: async (mailbox) => {
      const first = await baseline(mailbox.connect());
      await mailbox.setSilent(true);
      const connector = mailbox.connect();
      const call = connector.readPage({ kind: "cursor", cursor: first.cursor });
      const rejected = assertRejects(call, "cancelled", mailbox.secret);
      await connector.closeOrCancel();
      await rejected;
    },
  },
];

async function withLimit(work: Promise<void>): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error(`The check did not end in ${CHECK_LIMIT_MS} ms`)),
      CHECK_LIMIT_MS,
    );
  });
  try {
    await Promise.race([work, limit]);
  } finally {
    clearTimeout(timer);
  }
}

async function runCheck(harness: ConformanceHarness, check: Check): Promise<void> {
  const mailbox = await harness.openMailbox();
  try {
    let failure: unknown;
    try {
      await withLimit(check.run(mailbox));
    } catch (error) {
      failure = error;
    }
    // A forbidden command is the most important defect, so report it before other failures.
    const trace = mailbox.trace();
    const forbidden = harness.findForbidden(trace);
    assert.equal(forbidden.length, 0, `forbidden commands: ${forbidden.join(" | ")}`);
    for (const secret of [mailbox.secret, WRONG_SECRET]) {
      assert.ok(!trace.some((line) => line.includes(secret)), "the trace has the secret");
    }
    if (failure !== undefined) throw failure;
    if (check.group !== "connection") {
      assert.ok(trace.length > 0, "the connector recorded no command");
    }
  } finally {
    await mailbox.close();
  }
}

/**
 * Runs the suite against one connector. Each check gets a new mailbox. After each check, the
 * suite compares the recorded commands with the read-only list.
 *
 * In a test: `expect((await runConformance(harness)).failures).toEqual([]);`
 */
export async function runConformance(
  harness: ConformanceHarness,
  groups: readonly ConformanceGroup[] = ["connection", "baseline", "incremental"],
): Promise<ConformanceReport> {
  const passed: string[] = [];
  const failures: { name: string; reason: string }[] = [];
  for (const check of CHECKS) {
    if (!groups.includes(check.group)) continue;
    const name = `${check.group}: ${check.name}`;
    try {
      await runCheck(harness, check);
      passed.push(name);
    } catch (error) {
      failures.push({ name, reason: error instanceof Error ? error.message : String(error) });
    }
  }
  return { passed, failures };
}

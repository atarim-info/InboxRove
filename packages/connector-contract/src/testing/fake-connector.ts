import {
  FIELD_LIMITS,
  MAX_PAGE_ROWS,
  type BaselineSession,
  type BaselineWindow,
  type ConnectionTestResult,
  type ConnectorCapabilities,
  type MailConnector,
  type MessageRow,
  type MessageSource,
  type PageRequest,
  type SyncPage,
} from "../connector.js";
import { ConnectorError } from "../errors.js";
import { readMessageText, type MessageText } from "../message-text.js";
import type { ConformanceHarness, ConformanceMailbox, TestMail } from "./conformance.js";
import { findForbiddenImapCommands } from "./imap-trace.js";

const DAY_MS = 86_400_000;
const TIMEOUT_MS = 50;

/** A mailbox in memory. Its commands and its UID rules are the same as in IMAP. */
export class FakeMailbox implements ConformanceMailbox {
  readonly secret = "fake-mailbox-secret";
  readonly messages = new Map<number, TestMail>();
  uidValidity = 1;
  silent = false;
  private uidNext = 1;
  private readonly commands: string[] = [];

  constructor(private readonly connectorClass: typeof FakeImapConnector = FakeImapConnector) {}

  connect(secret = this.secret): MailConnector {
    return new this.connectorClass(this, secret);
  }

  async deliver(mails: readonly TestMail[]): Promise<readonly string[]> {
    return mails.map((mail) => {
      const uid = this.uidNext++;
      this.messages.set(uid, mail);
      return String(uid);
    });
  }

  async setUnread(sourceKey: string, unread: boolean): Promise<void> {
    const mail = this.messages.get(Number(sourceKey));
    if (mail) this.messages.set(Number(sourceKey), { ...mail, unread });
  }

  async remove(sourceKey: string): Promise<void> {
    this.messages.delete(Number(sourceKey));
  }

  async startNewEpoch(): Promise<void> {
    this.uidValidity += 1;
  }

  async setSilent(silent: boolean): Promise<void> {
    this.silent = silent;
  }

  recordCommand(line: string): void {
    this.commands.push(line);
  }

  trace(): readonly string[] {
    return this.commands;
  }

  async close(): Promise<void> {
    this.messages.clear();
  }
}

/** The content of each opaque value. */
interface ScanState {
  readonly epoch: number;
  readonly days: number;
  readonly cap: number;
  readonly truncated: boolean;
  /** Every UID in the window at the start of the pass. */
  readonly uids: readonly number[];
  /** What the next pages must still return. */
  readonly pendingUids: readonly number[];
  readonly pendingRemovals: readonly number[];
}

function headerOf(mail: TestMail, name: string): string {
  const unfolded = mail.headers.replace(/\r\n[ \t]+/g, " ");
  const prefix = `${name.toLowerCase()}:`;
  const line = unfolded.split("\r\n").find((item) => item.toLowerCase().startsWith(prefix));
  return line?.slice(prefix.length).trim() ?? "";
}

/**
 * A small connector for the tests of the suite and of the sync engine. It does not decode
 * header text. The tests make a subclass to add one defect.
 */
export class FakeImapConnector implements MailConnector {
  private stopActiveCall: (() => void) | undefined;

  constructor(
    protected readonly mailbox: FakeMailbox,
    protected readonly secret: string,
  ) {}

  capabilities(): ConnectorCapabilities {
    return {
      authenticationModes: ["password"],
      metadataFields: ["from", "to", "subject", "receivedAt", "unread", "snippet", "messageId"],
      externalLinkSupport: false,
    };
  }

  async testConnection(): Promise<ConnectionTestResult> {
    try {
      await this.openInbox();
      return { status: "supported" };
    } catch (error) {
      if (!(error instanceof ConnectorError)) throw error;
      if (error.code === "auth_failed") return { status: "authRequired", code: error.code };
      return {
        status: "unavailable",
        code: error.code === "timeout" ? "timeout" : "unavailable",
      };
    }
  }

  async beginBaseline(window: BaselineWindow, cap: number): Promise<BaselineSession> {
    await this.openInbox();
    const { uids, truncated } = await this.search(window.days, cap);
    const epoch = this.mailbox.uidValidity;
    const state: ScanState = {
      epoch,
      days: window.days,
      cap,
      truncated,
      uids,
      pendingUids: uids,
      pendingRemovals: [],
    };
    return { value: JSON.stringify(state), sourceEpoch: String(epoch) };
  }

  async readPage(request: PageRequest): Promise<SyncPage> {
    await this.openInbox();
    let state = this.parse(request);
    this.checkEpoch(state.epoch);
    if (request.kind === "cursor") {
      const { uids, truncated } = await this.search(state.days, state.cap);
      const current = new Set(uids);
      const pendingRemovals = state.uids.filter((uid) => !current.has(uid));
      state = { ...state, uids, truncated, pendingUids: uids, pendingRemovals };
    }

    const removals = state.pendingRemovals.slice(0, MAX_PAGE_ROWS);
    const pageUids = state.pendingUids.slice(0, MAX_PAGE_ROWS - removals.length);
    const content = {
      upserts: await this.fetch(pageUids),
      removals: removals.map(String),
      sourceEpoch: String(state.epoch),
    };
    const next: ScanState = {
      ...state,
      pendingUids: state.pendingUids.slice(pageUids.length),
      pendingRemovals: state.pendingRemovals.slice(removals.length),
    };
    const value = JSON.stringify(next);
    return next.pendingUids.length + next.pendingRemovals.length > 0
      ? { ...content, continuation: value }
      : { ...content, completedCursor: value, truncated: next.truncated };
  }

  async readText({ sourceKey, sourceEpoch }: MessageSource): Promise<MessageText | undefined> {
    await this.openInbox();
    if (sourceEpoch !== String(this.mailbox.uidValidity)) return undefined;
    await this.send(`UID FETCH ${sourceKey} (UID BODY.PEEK[TEXT]<0.524288>)`);
    const mail = this.mailbox.messages.get(Number(sourceKey));
    const read = () => mail?.body ?? "";
    return mail && readMessageText({ type: "text/plain", isAttachment: false, parts: [], read });
  }

  async closeOrCancel(): Promise<void> {
    this.stopActiveCall?.();
  }

  protected async openInbox(): Promise<void> {
    await this.send(this.loginTrace());
    if (this.secret !== this.mailbox.secret) throw new ConnectorError("auth_failed");
    await this.send("EXAMINE INBOX");
  }

  protected loginTrace(): string {
    return "LOGIN <redacted>";
  }

  protected record(line: string): void {
    this.mailbox.recordCommand(line);
  }

  protected checkEpoch(epoch: number): void {
    if (epoch !== this.mailbox.uidValidity) throw new ConnectorError("cursor_invalid");
  }

  protected clean(text: string, limit: number): string {
    return text.replace(/\p{Cc}/gu, "").slice(0, limit);
  }

  /** Records the command. A silent mailbox does not reply, so the call ends with an error. */
  protected async send(line: string): Promise<void> {
    this.record(line);
    if (!this.mailbox.silent) return;
    await new Promise<never>((_, reject) => {
      const timer = setTimeout(() => reject(new ConnectorError("timeout")), TIMEOUT_MS);
      this.stopActiveCall = () => {
        clearTimeout(timer);
        reject(new ConnectorError("cancelled"));
      };
    });
  }

  private parse(request: PageRequest): ScanState {
    if (request.kind === "baseline") return JSON.parse(request.session.value) as ScanState;
    const value = request.kind === "cursor" ? request.cursor : request.continuation;
    return JSON.parse(value) as ScanState;
  }

  private async search(days: number, cap: number) {
    await this.send("UID SEARCH SINCE <date>");
    const since = Date.now() - days * DAY_MS;
    const found = [...this.mailbox.messages]
      .filter(([, mail]) => mail.receivedAt.getTime() >= since)
      .map(([uid]) => uid)
      .sort((a, b) => b - a);
    return { uids: found.slice(0, cap), truncated: found.length > cap };
  }

  private async fetch(uids: readonly number[]): Promise<MessageRow[]> {
    if (uids.length === 0) return [];
    await this.send(
      `UID FETCH ${uids.join(",")} (UID FLAGS INTERNALDATE BODY.PEEK[HEADER.FIELDS (FROM TO SUBJECT DATE MESSAGE-ID)] BODY.PEEK[TEXT]<0.2048>)`,
    );
    return uids.flatMap((uid) => {
      const mail = this.mailbox.messages.get(uid);
      return mail ? [this.toRow(uid, mail)] : [];
    });
  }

  private toRow(uid: number, mail: TestMail): MessageRow {
    const field = (name: string, limit: number) => this.clean(headerOf(mail, name), limit);
    return {
      sourceKey: String(uid),
      receivedAt: mail.receivedAt,
      dateIsFallback: Number.isNaN(Date.parse(headerOf(mail, "Date"))),
      from: field("From", FIELD_LIMITS.from),
      to: field("To", FIELD_LIMITS.to),
      subject: field("Subject", FIELD_LIMITS.subject),
      unread: mail.unread,
      snippet: this.clean(mail.body, FIELD_LIMITS.snippet),
      messageId: field("Message-ID", FIELD_LIMITS.messageId),
    };
  }
}

/** Gives the suite a new fake mailbox for each check. */
export function fakeHarness(
  connectorClass: typeof FakeImapConnector = FakeImapConnector,
): ConformanceHarness {
  return {
    openMailbox: async () => new FakeMailbox(connectorClass),
    findForbidden: findForbiddenImapCommands,
  };
}

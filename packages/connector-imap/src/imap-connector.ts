import {
  ConnectorError,
  MAX_PAGE_ROWS,
  normalizeHeaders,
  readMessageText,
  type BaselineSession,
  type BaselineWindow,
  type ConnectionTestResult,
  type ConnectorCapabilities,
  type MailConnector,
  type MailPart,
  type MessageRow,
  type MessageSource,
  type MessageText,
  type PageRequest,
  type SyncPage,
} from "@inboxrove/connector-contract";
import { FULL_TEXT_BYTES, LONG_SNIPPET_BYTES } from "./command-policy.js";
import type { ConnectionLimiter } from "./connection-limiter.js";
import { toConnectorError } from "./error-map.js";
import {
  createReadOnlyImapClient,
  type ReadOnlyImapClient,
  type ReadOnlyImapOptions,
} from "./guarded-client.js";
import { SNIPPET_VERSION, decodeState, encodeState, type ScanState } from "./scan-state.js";
import { extractSnippet, lacksBoundary, parseMessage, partTypes } from "./snippet.js";
import { formatUids } from "./uid-ranges.js";

export interface ImapConnectorOptions extends ReadOnlyImapOptions {
  readonly accountId: string;
  /** The limit for this account, for example `maxConnections` of the provider preset. */
  readonly maxConnections: number;
  /** One limiter for the whole process. */
  readonly limiter: ConnectionLimiter;
  /** Gets facts for the log when a message has no readable text. They have no mail content. */
  readonly onNoText?: (facts: NoTextFacts) => void;
  /** Gets facts for the log after a second read for the snippets. They have no mail content. */
  readonly onLongSnippets?: (facts: LongSnippetFacts) => void;
}

export interface LongSnippetFacts {
  /** The messages whose first bytes showed no words. */
  readonly messageCount: number;
  /** Of these, the messages for which the server left the text out of its first answer. */
  readonly withoutAnswer: number;
  /** Of these, the multipart messages without the separator of the parts in the header fields. */
  readonly withoutBoundary: number;
  readonly foundCount: number;
  /** Some of the messages that still have no snippet. */
  readonly missing: readonly NoTextFacts[];
}

export interface NoTextFacts {
  /** False when the server left the text out of its answer. */
  readonly hasAnswer: boolean;
  readonly byteCount: number;
  readonly partTypes: readonly string[];
}

const DEFAULT_TIMEOUT_MS = 30_000;
/** A connection that waits longer than this for the next page is closed. */
const MAX_IDLE_MS = 10_000;
const DAY_MS = 86_400_000;

const FETCH_QUERY = {
  uid: true,
  flags: true,
  internalDate: true,
  headers: [
    "FROM",
    "TO",
    "SUBJECT",
    "DATE",
    "MESSAGE-ID",
    "CONTENT-TYPE",
    "CONTENT-TRANSFER-ENCODING",
  ],
  // The command guard permits only this range.
  bodyParts: [{ key: "TEXT", start: 0, maxLength: 2_048 }],
};

const TEXT_QUERY = {
  uid: true,
  headers: ["CONTENT-TYPE", "CONTENT-TRANSFER-ENCODING"],
  bodyParts: [{ key: "TEXT", start: 0, maxLength: FULL_TEXT_BYTES }],
};

const LONG_SNIPPET_QUERY = {
  ...TEXT_QUERY,
  bodyParts: [{ key: "TEXT", start: 0, maxLength: LONG_SNIPPET_BYTES }],
};
/** The messages of one command of the second read. */
const LONG_SNIPPET_GROUP = 20;
const MAX_LOGGED_MESSAGES = 5;

/** An open connection with its place in the limiter. */
interface Session {
  readonly client: ReadOnlyImapClient;
  readonly release: () => void;
}

/** What `withInbox()` gives to its work. */
interface Inbox {
  readonly client: ReadOnlyImapClient;
  readonly uidValidity: string;
  readonly modseq?: string;
}

/**
 * Reads one IMAP account. Make one call at a time.
 *
 * The connection stays open between the pages of one pass, because providers limit the number
 * of sign-ins. It closes after the last page, after an error, after `closeOrCancel()`, and when
 * no call comes for 10 seconds.
 */
export class ImapConnector implements MailConnector {
  private cancellation = new AbortController();
  private session: Session | undefined;
  private idleTimer: NodeJS.Timeout | undefined;

  constructor(private readonly options: ImapConnectorOptions) {}

  capabilities(): ConnectorCapabilities {
    return {
      authenticationModes: ["password"],
      metadataFields: ["from", "to", "subject", "receivedAt", "unread", "snippet", "messageId"],
      externalLinkSupport: false,
    };
  }

  async testConnection(): Promise<ConnectionTestResult> {
    try {
      await this.withInbox(async () => ({ result: undefined, isLast: true }));
      return { status: "supported" };
    } catch (error) {
      const code = error instanceof ConnectorError ? error.code : "unavailable";
      if (code === "auth_failed") return { status: "authRequired", code };
      // A connection test has no cursor, and a cancelled test has no health result.
      if (code === "cancelled" || code === "cursor_invalid") {
        return { status: "unavailable", code: "unavailable" };
      }
      return { status: "unavailable", code };
    }
  }

  async beginBaseline({ days }: BaselineWindow, cap: number): Promise<BaselineSession> {
    return this.withInbox(async ({ client, uidValidity }) => {
      const found = await searchWindow(client, days, cap);
      const state: ScanState = {
        uidValidity,
        days,
        cap,
        ...found,
        unread: [],
        pending: found.window,
        removals: [],
        isCompared: false,
        snippetVersion: SNIPPET_VERSION,
      };
      const result = { value: encodeState(state), sourceEpoch: uidValidity };
      return { result, isLast: false };
    });
  }

  async readPage(request: PageRequest): Promise<SyncPage> {
    const start = decodeState(request);
    return this.withInbox(async (inbox) => {
      const { client, uidValidity } = inbox;
      if (start.uidValidity !== uidValidity) throw new ConnectorError("cursor_invalid");
      let state = start;
      // A baseline compares at its end, to find the messages that arrived in the meantime.
      if (!state.isCompared && state.pending.length === 0) state = await compare(inbox, state);

      const removals = state.removals.slice(0, MAX_PAGE_ROWS);
      const pageSize = MAX_PAGE_ROWS - removals.length;
      // The newest messages have the highest UIDs. They come first.
      const uids = pageSize > 0 ? state.pending.slice(-pageSize) : [];
      const upserts = await this.addLongSnippets(client, await fetchRows(client, uids));
      const content = {
        upserts,
        removals: removals.map(String),
        sourceEpoch: uidValidity,
      };
      const next: ScanState = {
        ...state,
        unread: updateUnread(state.unread, upserts),
        pending: state.pending.slice(0, state.pending.length - uids.length),
        removals: state.removals.slice(removals.length),
      };
      const isLast = next.isCompared && next.pending.length + next.removals.length === 0;
      const value = encodeState(next);
      return {
        result: isLast
          ? { ...content, completedCursor: value, truncated: next.truncated }
          : { ...content, continuation: value },
        isLast,
      };
    });
  }

  async readText({ sourceKey, sourceEpoch }: MessageSource): Promise<MessageText | undefined> {
    return this.withInbox(async ({ client, uidValidity }) => {
      let result: MessageText | undefined;
      // In another epoch, this UID is another message.
      if (uidValidity === sourceEpoch) {
        for await (const message of client.fetch(sourceKey, TEXT_QUERY, { uid: true })) {
          if (String(message.uid) !== sourceKey) continue;
          const answer = message.bodyParts?.get("text");
          const body = answer || Buffer.alloc(0);
          const isCut = body.length >= FULL_TEXT_BYTES;
          const parsed = parseMessage(message.headers ?? Buffer.alloc(0), body, isCut);
          result = readMessageText(parsed);
          if (result.text === "") {
            this.options.onNoText?.(noTextFacts(answer, parsed));
          }
        }
      }
      return { result, isLast: true };
    });
  }

  /**
   * In many designed messages, the first bytes have only style data. Then this reads more bytes.
   * A slow server must not stop the pass, so after a third of the time, the other messages of the
   * page stay without a snippet.
   */
  private async addLongSnippets(
    client: ReadOnlyImapClient,
    fetched: readonly FetchedRow[],
  ): Promise<MessageRow[]> {
    const empty = fetched.filter(({ row }) => row.snippet === undefined);
    const snippets = new Map<string, string>();
    const missing: NoTextFacts[] = [];
    let withoutBoundary = 0;
    const end = Date.now() + this.timeoutMs / 3;
    for (let index = 0; index < empty.length; index += LONG_SNIPPET_GROUP) {
      if (Date.now() > end) break;
      const group = empty.slice(index, index + LONG_SNIPPET_GROUP);
      const uids = group.map(({ row }) => Number(row.sourceKey)).sort((a, b) => a - b);
      for await (const message of client.fetch(formatUids(uids), LONG_SNIPPET_QUERY, {
        uid: true,
      })) {
        const headers = message.headers ?? Buffer.alloc(0);
        const answer = message.bodyParts?.get("text");
        const body = answer || Buffer.alloc(0);
        if (lacksBoundary(headers)) withoutBoundary += 1;
        const snippet = extractSnippet(headers, body);
        if (snippet !== undefined) snippets.set(String(message.uid), snippet);
        else missing.push(noTextFacts(answer, parseMessage(headers, body)));
      }
    }
    if (empty.length > 0) {
      this.options.onLongSnippets?.({
        messageCount: empty.length,
        withoutAnswer: empty.filter(({ hasBody }) => !hasBody).length,
        withoutBoundary,
        foundCount: snippets.size,
        missing: missing.slice(0, MAX_LOGGED_MESSAGES),
      });
    }
    return fetched.map(({ row }) => {
      const snippet = row.snippet ?? snippets.get(row.sourceKey);
      return { ...row, ...(snippet !== undefined && { snippet }) };
    });
  }

  async closeOrCancel(): Promise<void> {
    this.cancellation.abort();
    this.cancellation = new AbortController();
    this.endSession();
  }

  /**
   * Runs `work` with the open connection, or with a new one. It rejects only with a
   * `ConnectorError`. After the last call of a pass, it signs out.
   */
  private async withInbox<T>(
    work: (inbox: Inbox) => Promise<{ readonly result: T; readonly isLast: boolean }>,
  ): Promise<T> {
    const { signal } = this.cancellation;
    clearTimeout(this.idleTimer);
    try {
      if (!this.session?.client.usable) {
        this.endSession();
        const release = await this.waitForPlace(signal);
        this.session = { client: createReadOnlyImapClient(this.options), release };
      }
      const { client } = this.session;
      return await this.withDeadline(signal, async (stopped) => {
        const run = async () => {
          if (!client.usable) {
            await client.connect();
            await client.openInbox();
          }
          return work(readInbox(client));
        };
        const { result, isLast } = await Promise.race([run(), stopped]);
        if (isLast) {
          // The result is complete, so an error or a slow answer to the sign-out is not important.
          await Promise.race([client.logout(), stopped]).catch(() => undefined);
          this.endSession();
        } else {
          const idleMs = Math.min(this.timeoutMs, MAX_IDLE_MS);
          this.idleTimer = setTimeout(() => this.endSession(), idleMs);
        }
        return result;
      });
    } catch (error) {
      this.endSession();
      if (signal.aborted) throw new ConnectorError("cancelled");
      throw toConnectorError(error);
    }
  }

  private get timeoutMs(): number {
    return this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  private endSession(): void {
    clearTimeout(this.idleTimer);
    this.session?.client.close();
    this.session?.release();
    this.session = undefined;
  }

  /** Waits for a free connection of this account. The returned function gives the place back. */
  private waitForPlace(signal: AbortSignal): Promise<() => void> {
    const { accountId, maxConnections, limiter } = this.options;
    return new Promise((resolve, reject) => {
      const occupy = () => new Promise<void>((release) => resolve(release));
      limiter.run(accountId, maxConnections, occupy, signal).catch(reject);
    });
  }

  /** The time limits of ImapFlow start again at each step. This one is for all steps together. */
  private async withDeadline<T>(
    signal: AbortSignal,
    work: (stopped: Promise<never>) => Promise<T>,
  ): Promise<T> {
    signal.throwIfAborted();
    let stop: (error: ConnectorError) => void = () => undefined;
    const stopped = new Promise<never>((_resolve, reject) => {
      stop = reject;
    });
    // The time can end before the first race starts.
    stopped.catch(() => undefined);
    const cancel = () => stop(new ConnectorError("cancelled"));
    signal.addEventListener("abort", cancel, { once: true });
    const timer = setTimeout(() => stop(new ConnectorError("timeout")), this.timeoutMs);
    try {
      return await work(stopped);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
    }
  }
}

function noTextFacts(answer: Buffer | false | undefined, parsed: MailPart): NoTextFacts {
  return {
    hasAnswer: Boolean(answer),
    byteCount: answer ? answer.length : 0,
    partTypes: partTypes(parsed),
  };
}

function readInbox(client: ReadOnlyImapClient): Inbox {
  const { mailbox } = client;
  // Without this number, a UID does not identify a message for longer than one connection.
  if (!mailbox || !mailbox.uidValidity) throw new ConnectorError("unsupported");
  return {
    client,
    uidValidity: String(mailbox.uidValidity),
    ...(mailbox.highestModseq && { modseq: String(mailbox.highestModseq) }),
  };
}

/** The server compares only the day. */
async function search(client: ReadOnlyImapClient, days: number, onlyUnread: boolean) {
  const query = { since: new Date(Date.now() - days * DAY_MS), ...(onlyUnread && { seen: false }) };
  const found = await client.search(query, { uid: true, strict: true });
  // The server refused the search. An empty list here would remove all messages.
  if (!Array.isArray(found)) throw new ConnectorError("unavailable");
  return [...found].sort((a, b) => a - b);
}

/** Finds the newest `cap` messages of the last days. */
async function searchWindow(client: ReadOnlyImapClient, days: number, cap: number) {
  const uids = await search(client, days, false);
  return { window: uids.slice(-cap), truncated: uids.length > cap };
}

/**
 * Finds the difference between the last pass and the server: new messages, messages that left
 * the window, and changes of the unread state. The next pages read only these messages.
 */
async function compare({ client, modseq }: Inbox, state: ScanState): Promise<ScanState> {
  // An open connection can miss the newest messages until the next command.
  await client.noop();
  const found = await searchWindow(client, state.days, state.cap);
  const before = new Set(state.window);
  const after = new Set(found.window);
  const added = found.window.filter((uid) => !before.has(uid));
  const kept = state.window.filter((uid) => after.has(uid));

  let changed: number[] = [];
  if (state.snippetVersion < SNIPPET_VERSION) {
    // An older version read the window, so some snippets can be missing. Read it one time again.
    changed = kept;
    // With the same change number, no message has a new state.
  } else if (modseq === undefined || modseq !== state.modseq) {
    const unreadNow = new Set(await search(client, state.days, true));
    const unreadBefore = new Set(state.unread);
    changed = kept.filter((uid) => unreadNow.has(uid) !== unreadBefore.has(uid));
  }
  return {
    ...state,
    ...found,
    unread: state.unread.filter((uid) => after.has(uid)),
    // The connection got this number at its start, so a later change always gives a new one.
    ...(modseq !== undefined && { modseq }),
    pending: [...added, ...changed].sort((a, b) => a - b),
    removals: state.window.filter((uid) => !after.has(uid)),
    isCompared: true,
    snippetVersion: SNIPPET_VERSION,
  };
}

/** Uses the state in the rows, because it can be newer than the result of the search. */
function updateUnread(unread: readonly number[], rows: readonly MessageRow[]): number[] {
  const result = new Set(unread);
  for (const row of rows) {
    if (row.unread) result.add(Number(row.sourceKey));
    else result.delete(Number(row.sourceKey));
  }
  return [...result];
}

interface FetchedRow {
  readonly row: MessageRow;
  /** False when the server left the text out of its answer. */
  readonly hasBody: boolean;
}

/** A message that another client removed in the meantime gives no row. */
async function fetchRows(
  client: ReadOnlyImapClient,
  uids: readonly number[],
): Promise<FetchedRow[]> {
  if (uids.length === 0) return [];
  const requested = new Set(uids);
  const rows = new Map<number, FetchedRow>();
  const observedAt = new Date();
  for await (const message of client.fetch(formatUids(uids), FETCH_QUERY, { uid: true })) {
    // A server can also send news about other messages.
    if (!requested.has(message.uid)) continue;
    const headers = message.headers ?? Buffer.alloc(0);
    const body = message.bodyParts?.get("text");
    const snippet = extractSnippet(headers, body || Buffer.alloc(0));
    const internalDate = message.internalDate ? new Date(message.internalDate) : undefined;
    rows.set(message.uid, {
      row: {
        sourceKey: String(message.uid),
        ...normalizeHeaders(headers, { internalDate, observedAt }),
        unread: !message.flags?.has("\\Seen"),
        ...(snippet !== undefined && { snippet }),
      },
      hasBody: Boolean(body),
    });
  }
  return [...rows.values()];
}

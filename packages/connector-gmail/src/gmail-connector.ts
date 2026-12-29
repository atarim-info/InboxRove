import { createHash } from "node:crypto";
import {
  ConnectorError,
  FIELD_LIMITS,
  MAX_PAGE_ROWS,
  cleanText,
  decodePartText,
  decodeUtf8,
  headerParameter,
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
import { GoogleClient, type GoogleClientOptions, type Query } from "./google-client.js";
import { getAccessToken, type TokenOptions } from "./oauth.js";
import { MESSAGE_PACE, RequestPace, type PaceOptions } from "./request-pace.js";
import { decodeState, encodeState, type ScanState } from "./scan-state.js";

export interface GmailConnectorOptions extends TokenOptions, GoogleClientOptions {
  /** The time limit of one call of the connector. */
  readonly timeoutMs?: number;
  /** The speed for the messages. The default is right for Google. */
  readonly pace?: PaceOptions;
}

const DEFAULT_TIMEOUT_MS = 30_000;
const DAY_MS = 86_400_000;
/** The most rows that Google gives in one answer. */
const LIST_SIZE = 500;
/** Google has a limit for requests at the same time. */
const PARALLEL_READS = 10;
/**
 * The messages of one page. At the permitted speed, a page of this size is ready long before the
 * time limit. A stop in the middle also loses less work.
 */
const PAGE_MESSAGES = 50;
/** After more changes than this, a new baseline is cheaper. */
const MAX_HISTORY_PAGES = 20;

const HEADERS = ["From", "To", "Subject", "Date", "Message-ID"];

/** The characters that Gmail writes in another form in a snippet. */
const ENTITIES: Readonly<Record<string, string>> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#39;": "'",
};

interface GmailMessage {
  readonly id: string;
  readonly labelIds?: readonly string[];
  readonly snippet?: string;
  readonly internalDate?: string;
  readonly payload?: { readonly headers?: readonly { name: string; value: string }[] };
}

/** One part of a message in the format `full`. */
interface GmailPart {
  readonly mimeType?: string;
  /** Only an attachment has a name. */
  readonly filename?: string;
  readonly headers?: readonly { name: string; value: string }[];
  readonly body?: { readonly data?: string };
  readonly parts?: readonly GmailPart[];
}

interface HistoryRecord {
  readonly messagesAdded?: readonly { message: { id: string } }[];
  readonly messagesDeleted?: readonly { message: { id: string } }[];
  readonly labelsAdded?: readonly { message: { id: string }; labelIds?: readonly string[] }[];
  readonly labelsRemoved?: readonly { message: { id: string } }[];
}

type Read = (path: string, query?: Query) => Promise<unknown>;

/** Reads the Inbox of one Gmail account with the Gmail API. Make one call at a time. */
export class GmailConnector implements MailConnector {
  private cancellation = new AbortController();
  private accessToken: string | undefined;
  private readonly client: GoogleClient;
  private readonly pace: RequestPace;

  constructor(private readonly options: GmailConnectorOptions) {
    this.client = new GoogleClient(options);
    this.pace = new RequestPace(options.pace ?? MESSAGE_PACE);
  }

  capabilities(): ConnectorCapabilities {
    return {
      authenticationModes: ["oauth"],
      metadataFields: ["from", "to", "subject", "receivedAt", "unread", "snippet", "messageId"],
      externalLinkSupport: false,
    };
  }

  async testConnection(): Promise<ConnectionTestResult> {
    try {
      await this.run((read) => readProfile(read));
      return { status: "supported" };
    } catch (error) {
      const code = error instanceof ConnectorError ? error.code : "unavailable";
      if (code === "auth_failed") return { status: "authRequired", code };
      if (code === "cancelled" || code === "cursor_invalid") {
        return { status: "unavailable", code: "unavailable" };
      }
      return { status: "unavailable", code };
    }
  }

  async beginBaseline({ days }: BaselineWindow, cap: number): Promise<BaselineSession> {
    return this.run(async (read) => {
      // The change number comes first, so the next pass finds the mail that arrives from now on.
      const { historyId, account } = await readProfile(read);
      const { ids, hasMore } = await listInbox(read, cap);
      const epoch = `${account}-${historyId}`;
      const state: ScanState = {
        epoch,
        days,
        cap,
        historyId,
        window: {},
        pending: ids,
        removals: [],
        hasMore,
        missingBefore: 0,
      };
      return { value: encodeState(state), sourceEpoch: epoch };
    });
  }

  async readPage(request: PageRequest): Promise<SyncPage> {
    const start = decodeState(request);
    return this.run(async (read, signal) => {
      const state = request.kind === "cursor" ? await findChanges(read, start) : start;
      const removals = state.removals.slice(0, MAX_PAGE_ROWS);
      const room = Math.min(PAGE_MESSAGES, MAX_PAGE_ROWS - removals.length);
      const ids = state.pending.slice(0, room);
      const messages = await readMessages(read, ids, () => this.pace.wait(signal));
      const { next, upserts } = addToWindow(
        {
          ...state,
          pending: state.pending.slice(ids.length),
          removals: state.removals.slice(removals.length),
        },
        ids,
        messages,
      );
      const content = { upserts, removals, sourceEpoch: state.epoch };
      if (next.pending.length + next.removals.length > 0) {
        return { ...content, continuation: encodeState(next) };
      }
      const done = endPass(next);
      return {
        ...content,
        completedCursor: encodeState(done),
        truncated: done.missingBefore > windowStart(done),
      };
    });
  }

  async readText({ sourceKey }: MessageSource): Promise<MessageText | undefined> {
    return this.run(async (read, signal) => {
      await this.pace.wait(signal);
      const message = (await read(`messages/${sourceKey}`, [["format", "full"]])) as
        { payload?: GmailPart } | undefined;
      return message && readMessageText(toMailPart(message.payload ?? {}));
    });
  }

  async closeOrCancel(): Promise<void> {
    this.cancellation.abort();
    this.cancellation = new AbortController();
  }

  /** Rejects only with a `ConnectorError`, or with a defect of InboxRove. */
  private async run<T>(work: (read: Read, signal: AbortSignal) => Promise<T>): Promise<T> {
    const { signal: cancelled } = this.cancellation;
    const deadline = AbortSignal.timeout(this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
    const signal = AbortSignal.any([cancelled, deadline]);
    try {
      signal.throwIfAborted();
      this.accessToken ??= await getAccessToken(this.client, this.options, signal);
      const token = this.accessToken;
      const read: Read = (path, query = []) =>
        this.client.read(`/gmail/v1/users/me/${path}`, query, token, signal);
      return await work(read, signal);
    } catch (error) {
      // The next call gets a new token. The old one can be too old.
      this.accessToken = undefined;
      if (cancelled.aborted) throw new ConnectorError("cancelled");
      if (deadline.aborted) throw new ConnectorError("timeout");
      throw error;
    }
  }
}

const windowStart = ({ days }: ScanState): number => Date.now() - days * DAY_MS;

async function readProfile(read: Read) {
  const profile = (await read("profile")) as
    { emailAddress?: unknown; historyId?: unknown } | undefined;
  if (!profile?.historyId || typeof profile.emailAddress !== "string") {
    throw new ConnectorError("unavailable");
  }
  // The hash shows that the owner chose another Google account. The address stays out of the data.
  const account = createHash("sha256").update(profile.emailAddress.toLowerCase()).digest("hex");
  return { historyId: String(profile.historyId), account: account.slice(0, 16) };
}

/** Finds the newest messages. Gmail lists the newest ones first. */
async function listInbox(read: Read, cap: number) {
  const ids: string[] = [];
  let pageToken: string | undefined;
  do {
    const answer = (await read("messages", [
      ["labelIds", "INBOX"],
      ["maxResults", String(LIST_SIZE)],
      ...(pageToken ? ([["pageToken", pageToken]] as const) : []),
    ])) as { messages?: { id: string }[]; nextPageToken?: string } | undefined;
    if (!answer) throw new ConnectorError("unavailable");
    ids.push(...(answer.messages ?? []).map(({ id }) => id));
    pageToken = answer.nextPageToken;
  } while (pageToken && ids.length <= cap);
  return { ids: ids.slice(0, cap), hasMore: ids.length > cap || pageToken !== undefined };
}

/** Finds the messages that changed after the last pass, and the messages that are too old now. */
async function findChanges(read: Read, state: ScanState): Promise<ScanState> {
  const { account } = await readProfile(read);
  if (!state.epoch.startsWith(`${account}-`)) throw new ConnectorError("cursor_invalid");

  const changed = new Set<string>();
  let historyId = state.historyId;
  let pageToken: string | undefined;
  let pages = 0;
  do {
    if (++pages > MAX_HISTORY_PAGES) throw new ConnectorError("cursor_invalid");
    const answer = (await read("history", [
      ["startHistoryId", state.historyId],
      ["maxResults", String(LIST_SIZE)],
      ...(pageToken ? ([["pageToken", pageToken]] as const) : []),
    ])) as { history?: HistoryRecord[]; historyId?: unknown; nextPageToken?: string } | undefined;
    // The status 404 means that the change number is too old.
    if (!answer) throw new ConnectorError("cursor_invalid");
    // The first answer has the lowest number. Later changes come again in the next pass.
    if (pages === 1 && answer.historyId) historyId = String(answer.historyId);
    for (const record of answer.history ?? []) {
      for (const id of changedIds(record, state.window)) changed.add(id);
    }
    pageToken = answer.nextPageToken;
  } while (pageToken);

  const oldest = windowStart(state);
  const removals = Object.keys(state.window).filter(
    (id) => (state.window[id] ?? 0) < oldest && !changed.has(id),
  );
  return {
    ...state,
    historyId,
    window: without(state.window, removals),
    pending: [...changed],
    removals,
  };
}

/** Leaves out changes of messages that are not in the Inbox, for example in the archive. */
function changedIds(record: HistoryRecord, window: ScanState["window"]): string[] {
  const { messagesAdded = [], messagesDeleted = [], labelsAdded = [], labelsRemoved = [] } = record;
  const toInbox = labelsAdded.filter(({ labelIds }) => labelIds?.includes("INBOX"));
  const known = [...messagesDeleted, ...labelsAdded, ...labelsRemoved].filter(
    ({ message }) => window[message.id] !== undefined,
  );
  return [...messagesAdded, ...toInbox, ...known].map(({ message }) => message.id);
}

/** A message that another client deleted in the meantime is not in the result. */
async function readMessages(
  read: Read,
  ids: readonly string[],
  waitForTurn: () => Promise<void>,
): Promise<Map<string, GmailMessage>> {
  const query: Query = [
    ["format", "metadata"],
    ...HEADERS.map((name) => ["metadataHeaders", name] as const),
  ];
  const messages = new Map<string, GmailMessage>();
  const waiting = [...ids];
  const readNext = async (): Promise<void> => {
    for (let id = waiting.shift(); id !== undefined; id = waiting.shift()) {
      await waitForTurn();
      const message = (await read(`messages/${id}`, query)) as GmailMessage | undefined;
      if (message) messages.set(id, message);
    }
  };
  try {
    await Promise.all(Array.from({ length: PARALLEL_READS }, readNext));
  } finally {
    // After an error, the other readers must not ask Google for more.
    waiting.length = 0;
  }
  return messages;
}

/** Puts the messages of one page in the window, and takes out the ones that left it. */
function addToWindow(
  state: ScanState,
  ids: readonly string[],
  messages: ReadonlyMap<string, GmailMessage>,
) {
  const oldest = windowStart(state);
  const observedAt = new Date();
  const window: Record<string, number> = { ...state.window };
  const removals = [...state.removals];
  const upserts: MessageRow[] = [];
  let oldCount = 0;
  for (const id of ids) {
    const message = messages.get(id);
    const time = Number(message?.internalDate ?? observedAt.getTime());
    if (time < oldest) oldCount += 1;
    if (message?.labelIds?.includes("INBOX") && time >= oldest) {
      window[id] = time;
      upserts.push(toRow(message, new Date(time), observedAt));
    } else if (window[id] !== undefined) {
      removals.push(id);
    }
  }
  // After a full page of old messages, the rest of the Inbox is older too.
  const isBelowWindow = ids.length > 0 && oldCount === ids.length;
  const next: ScanState = {
    ...state,
    window: without(window, removals),
    removals,
    ...(isBelowWindow && { hasMore: false }),
  };
  return { next, upserts };
}

/**
 * Records from when on messages are missing because of the cap. When the window grows above the
 * cap, its oldest messages leave it. The database also removes their rows, because it keeps the
 * same number of messages.
 */
function endPass(state: ScanState): ScanState {
  const newestFirst = Object.entries(state.window).sort(([, a], [, b]) => b - a);
  const kept = newestFirst.slice(0, state.cap);
  if (!state.hasMore && kept.length === newestFirst.length) return state;
  const missingBefore = Math.max(state.missingBefore, kept.at(-1)?.[1] ?? 0);
  return { ...state, hasMore: false, window: Object.fromEntries(kept), missingBefore };
}

function without(window: ScanState["window"], ids: readonly string[]): Record<string, number> {
  const removed = new Set(ids);
  return Object.fromEntries(Object.entries(window).filter(([id]) => !removed.has(id)));
}

function toMailPart(part: GmailPart): MailPart {
  const header = (name: string) =>
    part.headers?.find((item) => item.name.toLowerCase() === name)?.value ?? "";
  return {
    type: part.mimeType?.toLowerCase() ?? "text/plain",
    isAttachment: Boolean(part.filename) || /^\s*attachment/i.test(header("content-disposition")),
    parts: (part.parts ?? []).map(toMailPart),
    read: () => {
      const bytes = Buffer.from(part.body?.data ?? "", "base64url");
      const charset = headerParameter(header("content-type"), "charset")?.toLowerCase();
      // Google can change the text to UTF-8, but the header keeps the old charset. The charset
      // iso-2022-jp also looks like UTF-8, but it has the character ESC.
      const text = bytes.includes(0x1b) ? undefined : decodeUtf8(bytes);
      return text ?? decodePartText(bytes, charset);
    },
  };
}

function toRow(message: GmailMessage, internalDate: Date, observedAt: Date): MessageRow {
  // A line break in a value would start another header.
  const lines = (message.payload?.headers ?? []).map(
    ({ name, value }) => `${name}: ${value.replace(/[\r\n]+/g, " ")}`,
  );
  const snippet = cleanText(
    (message.snippet ?? "").replace(/&(?:amp|lt|gt|quot|#39);/g, (text) => ENTITIES[text] ?? text),
    FIELD_LIMITS.snippet,
  );
  return {
    sourceKey: message.id,
    ...normalizeHeaders(Buffer.from(lines.join("\r\n"), "utf8"), { internalDate, observedAt }),
    unread: message.labelIds?.includes("UNREAD") ?? false,
    ...(snippet !== "" && { snippet }),
  };
}

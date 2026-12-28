import { ConnectorError, type PageRequest } from "@inboxrove/connector-contract";

/** The content of the opaque strings: the baseline session, the continuation and the cursor. */
export interface ScanState {
  readonly epoch: string;
  readonly days: number;
  readonly cap: number;
  /** The change number of the mailbox. The next pass reads the changes after it. */
  readonly historyId: string;
  /** The messages that InboxRove shows, with the time in milliseconds at Gmail. */
  readonly window: Readonly<Record<string, number>>;
  /** What the next pages must still return. */
  readonly pending: readonly string[];
  readonly removals: readonly string[];
  /** True while a baseline has more messages in the Inbox than it may read. */
  readonly hasMore: boolean;
  /** Messages before this time are missing because of the cap. Zero means none. */
  readonly missingBefore: number;
}

/** Version 1 is from a scope without snippets, so its messages must be read again. */
const VERSION = 2;

export function encodeState(state: ScanState): string {
  return JSON.stringify({ version: VERSION, ...state });
}

/** A string from another version needs a new baseline. */
export function decodeState(request: PageRequest): ScanState {
  try {
    const { version, ...state } = JSON.parse(valueOf(request)) as ScanState & { version: unknown };
    if (version !== VERSION) throw new TypeError();
    return state;
  } catch {
    throw new ConnectorError("cursor_invalid");
  }
}

function valueOf(request: PageRequest): string {
  switch (request.kind) {
    case "baseline":
      return request.session.value;
    case "continuation":
      return request.continuation;
    case "cursor":
      return request.cursor;
  }
}

import { ConnectorError, type PageRequest } from "@inboxrove/connector-contract";
import { formatUids, parseUids } from "./uid-ranges.js";

/** The content of the opaque strings: the baseline session, the continuation and the cursor. */
export interface ScanState {
  readonly uidValidity: string;
  readonly days: number;
  readonly cap: number;
  readonly truncated: boolean;
  /** Each UID in the window, in ascending order. */
  readonly window: readonly number[];
  /** The unread messages of the window, as the last rows showed them. */
  readonly unread: readonly number[];
  /** The change number of the mailbox (CONDSTORE), if the server has one. */
  readonly modseq?: string;
  /** The version of the code that read the snippets of the window. */
  readonly snippetVersion: number;
  /** What the next pages must still return. */
  readonly pending: readonly number[];
  readonly removals: readonly number[];
  /** True when this pass compared the window with the server. */
  readonly isCompared: boolean;
}

const VERSION = 1;

/** Add one when a change finds more snippets. The next pass then reads the window one time again. */
export const SNIPPET_VERSION = 2;

export function encodeState(state: ScanState): string {
  return JSON.stringify({
    version: VERSION,
    ...state,
    window: formatUids(state.window),
    unread: formatUids(state.unread),
    pending: formatUids(state.pending),
    removals: formatUids(state.removals),
  });
}

/** A string that is damaged, or from another version, needs a new baseline. */
export function decodeState(request: PageRequest): ScanState {
  try {
    const value = valueOf(request);
    const fields = JSON.parse(value) as Record<string, unknown>;
    const { uidValidity, days, cap, truncated, modseq, isCompared } = fields;
    if (fields.version !== VERSION || typeof uidValidity !== "string") throw new TypeError();
    return {
      uidValidity,
      days: Number(days),
      cap: Number(cap),
      truncated: truncated === true,
      window: parseUids(String(fields.window)),
      unread: parseUids(String(fields.unread)),
      pending: parseUids(String(fields.pending)),
      removals: parseUids(String(fields.removals)),
      ...(typeof modseq === "string" && { modseq }),
      // Older versions of this program did not store the number.
      snippetVersion: Number(fields.snippetVersion ?? 1),
      // Each pass that starts at a cursor compares again.
      isCompared: request.kind !== "cursor" && isCompared === true,
    };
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

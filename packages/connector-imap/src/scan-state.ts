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
  /** What the next pages must still return. */
  readonly pending: readonly number[];
  readonly removals: readonly number[];
  /** True when this pass compared the window with the server. */
  readonly isCompared: boolean;
}

const VERSION = 1;

export function encodeState(state: ScanState): string {
  return JSON.stringify({
    version: VERSION,
    ...state,
    window: formatUids(state.window),
    pending: formatUids(state.pending),
    removals: formatUids(state.removals),
  });
}

/** A string that is damaged, or from another version, needs a new baseline. */
export function decodeState(request: PageRequest): ScanState {
  try {
    const value = valueOf(request);
    const { version, uidValidity, days, cap, truncated, window, pending, removals, isCompared } =
      JSON.parse(value) as Record<string, unknown>;
    if (version !== VERSION || typeof uidValidity !== "string") throw new TypeError();
    return {
      uidValidity,
      days: Number(days),
      cap: Number(cap),
      truncated: truncated === true,
      window: parseUids(String(window)),
      pending: parseUids(String(pending)),
      removals: parseUids(String(removals)),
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

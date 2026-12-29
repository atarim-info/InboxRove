import { ConnectorError, type MailConnector } from "@inboxrove/connector-contract";
import {
  claimTextRequest,
  findAccount,
  findMessage,
  findTextProblem,
  finishTextRequest,
  type Db,
  type MessageTextState,
  type TextClaim,
  type TextProblem,
} from "@inboxrove/db";
import { toHealthCode } from "./account-job.js";
import type { Clock } from "./clock.js";

export interface TextReaderOptions {
  readonly db: Db;
  readonly clock: Clock;
  readonly connectorFor: (claim: TextClaim) => Promise<MailConnector>;
  readonly onFailure: (claim: TextClaim, code: TextProblem) => void;
  /** For an error of the database or of the program. */
  readonly onError: (error: unknown) => void;
}

/** The owner waits for the text, so look for a request often. */
const POLL_MS = 1_000;
/** One slow provider must not stop the texts of the other accounts. */
const READERS = 3;

/**
 * Reads the texts that the owner asked for. It does not change the state of the account, so a
 * problem here does not stop the sync.
 */
export async function runTextReader(
  options: TextReaderOptions,
  stopping: AbortSignal,
): Promise<void> {
  await Promise.all(Array.from({ length: READERS }, () => readRequests(options, stopping)));
}

async function readRequests(options: TextReaderOptions, stopping: AbortSignal): Promise<void> {
  while (!stopping.aborted) {
    const hadRequest = await readNext(options, stopping).catch((error: unknown) => {
      options.onError(error);
      return false;
    });
    if (!hadRequest) await options.clock.sleep(POLL_MS, stopping);
  }
}

/** Returns false if nobody waits for a text. */
async function readNext(options: TextReaderOptions, stopping: AbortSignal): Promise<boolean> {
  const { db, clock, onFailure } = options;
  const claim = await claimTextRequest(db, clock.now());
  if (!claim) return false;
  const state = await readState(options, claim, stopping);
  await finishTextRequest(db, claim, state, clock.now());
  if (state.status === "failed") onFailure(claim, state.problem);
  return true;
}

async function readState(
  { db, connectorFor, onError }: TextReaderOptions,
  claim: TextClaim,
  stopping: AbortSignal,
): Promise<MessageTextState> {
  const [message, account] = await Promise.all([
    findMessage(db, claim.owner_id, claim.message_id),
    findAccount(db, claim.owner_id, claim.account_id),
  ]);
  if (!message || !account) return { status: "failed", problem: "message_missing" };
  const problem = findTextProblem(account);
  if (problem) return { status: "failed", problem };
  try {
    const connector = await connectorFor(claim);
    const cancel = () => void connector.closeOrCancel();
    stopping.addEventListener("abort", cancel, { once: true });
    try {
      stopping.throwIfAborted();
      const text = await connector.readText({
        sourceKey: message.source_key,
        sourceEpoch: message.source_epoch,
      });
      return text ? { status: "ready", ...text } : { status: "failed", problem: "message_missing" };
    } finally {
      stopping.removeEventListener("abort", cancel);
      await connector.closeOrCancel();
    }
  } catch (error) {
    // The next worker reads it.
    if (stopping.aborted) return { status: "loading" };
    if (!(error instanceof ConnectorError)) onError(error);
    return { status: "failed", problem: toHealthCode(error) };
  }
}

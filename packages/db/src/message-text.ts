import type { HealthCode, MessageText } from "@inboxrove/connector-contract";
import type { Db } from "mongodb";
import type { MailAccountDoc, MailMessageDoc } from "./mail.js";
import { ownerCollection, type OwnedDoc } from "./owner-collection.js";
import { COLLECTIONS } from "./schema.js";

/** InboxRove deletes its copy of a text after this time. */
export const TEXT_LIFETIME_MS = 3_600_000;
/** After this time, the worker that took the request does not work any more. */
export const TEXT_CLAIM_MS = 120_000;

/** Why there is no text. */
export type TextProblem = HealthCode | "account_not_active" | "message_missing";

/** The text of one message that the owner opened. Only the worker reads it from the provider. */
export interface MessageTextDoc extends OwnedDoc {
  readonly message_id: string;
  readonly account_id: string;
  readonly status: "waiting" | "reading" | "ready" | "failed";
  readonly requested_at: Date;
  readonly claimed_at?: Date;
  /** MongoDB deletes the document some time after this moment. No query may use it any more. */
  readonly expires_at: Date;
  readonly text?: string;
  readonly is_cut?: boolean;
  readonly links?: MessageText["links"];
  readonly problem?: TextProblem;
}

export type MessageTextState =
  | { readonly status: "loading" }
  | ({ readonly status: "ready" } & MessageText)
  | { readonly status: "failed"; readonly problem: TextProblem };

/** A request that this worker took. */
export type TextClaim = Pick<MessageTextDoc, "owner_id" | "account_id" | "message_id"> & {
  readonly claimed_at: Date;
};

const texts = (db: Db, ownerId: string) =>
  ownerCollection<MessageTextDoc>(db, COLLECTIONS.messageText, ownerId);

const expiryAfter = (now: Date): Date => new Date(now.getTime() + TEXT_LIFETIME_MS);

function toState({
  status,
  text = "",
  is_cut,
  links = [],
  problem,
}: MessageTextDoc): MessageTextState {
  if (status === "ready") return { status, text, isCut: is_cut ?? false, links };
  if (status === "failed") return { status, problem: problem ?? "unavailable" };
  return { status: "loading" };
}

/** InboxRove does not contact the provider in these states, also not for one text. */
export function findTextProblem(
  account: Pick<MailAccountDoc, "lifecycle_state" | "health_code">,
): TextProblem | undefined {
  if (account.lifecycle_state !== "active") return "account_not_active";
  return account.health_code === "rate_limited" ? "rate_limited" : undefined;
}

/** Returns null if nobody asked for the text in the last hour. */
export async function findMessageText(
  db: Db,
  ownerId: string,
  messageId: string,
  now: Date,
): Promise<MessageTextState | null> {
  const doc = await texts(db, ownerId).findOne({
    message_id: messageId,
    expires_at: { $gt: now },
  });
  return doc && toState(doc);
}

/** Asks the worker for the text. A text that is there already needs no new request. */
export async function requestMessageText(
  db: Db,
  message: Pick<MailMessageDoc, "id" | "owner_id">,
  account: MailAccountDoc,
  now: Date,
): Promise<MessageTextState> {
  const current = await findMessageText(db, message.owner_id, message.id, now);
  if (current && current.status !== "failed") return current;
  const problem = findTextProblem(account);
  if (problem) return { status: "failed", problem };
  try {
    await texts(db, message.owner_id).updateOne(
      { message_id: message.id, $or: [{ status: "failed" }, { expires_at: { $lte: now } }] },
      {
        $set: {
          account_id: account.id,
          status: "waiting",
          requested_at: now,
          expires_at: expiryAfter(now),
        },
        $unset: { claimed_at: "", text: "", is_cut: "", links: "", problem: "" },
      },
      { upsert: true },
    );
  } catch (error) {
    // Another request made the document in the meantime.
    if ((error as { code?: unknown }).code !== 11_000) throw error;
  }
  return { status: "loading" };
}

/**
 * Ends a request. With `loading`, another worker can take it at once. It does nothing if another
 * worker has the request now, or if the owner disconnected the account.
 */
export async function finishTextRequest(
  db: Db,
  { owner_id, message_id, claimed_at }: TextClaim,
  state: MessageTextState,
  now: Date,
): Promise<void> {
  await texts(db, owner_id).updateOne(
    { message_id, status: "reading", claimed_at },
    {
      $set: {
        ...(state.status === "loading" && { status: "waiting" }),
        ...(state.status === "ready" && {
          status: "ready",
          text: state.text,
          is_cut: state.isCut,
          links: state.links,
          expires_at: expiryAfter(now),
        }),
        ...(state.status === "failed" && { status: "failed", problem: state.problem }),
      },
    },
  );
}

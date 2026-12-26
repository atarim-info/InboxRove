import type { MailAccountDoc, SeenState } from "@inboxrove/db";
import { createToken, readToken } from "./signed-token.js";

/** Tells which state of an account the client saw. An acknowledgement goes up to this state. */
export function createPublicationToken(
  secret: string,
  { owner_id, id, generation, sync_sequence }: MailAccountDoc,
): string {
  // A 64-bit number goes as a text, because JSON.parse can change a large number.
  return createToken(secret, ["publication", owner_id, id], [generation, sync_sequence.toString()]);
}

/** Returns undefined if this server did not make the token for this owner and this account. */
export function readPublicationToken(
  secret: string,
  { owner_id, id }: MailAccountDoc,
  token: string,
): SeenState | undefined {
  const payload = readToken(secret, ["publication", owner_id, id], token);
  if (!payload) return undefined;
  const [generation, sequence] = payload as [number, string];
  return { generation, sequence };
}

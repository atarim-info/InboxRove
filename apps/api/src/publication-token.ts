import type { MailAccountDoc } from "@inboxrove/db";
import { createToken } from "./signed-token.js";

/** Tells which state of an account the client saw. An acknowledgement goes up to this state. */
export function createPublicationToken(
  secret: string,
  { owner_id, id, generation, sync_sequence }: MailAccountDoc,
): string {
  // A 64-bit number goes as a text, because JSON.parse can change a large number.
  return createToken(secret, ["publication", owner_id, id], [generation, sync_sequence.toString()]);
}

import type { Message, Operations } from "@inboxrove/api-types";
import type { ApiClient } from "../api/client.js";

export interface MessageFilter {
  /** Null for all accounts. */
  readonly accountId: string | null;
  readonly isUnreadOnly: boolean;
  readonly isImportantOnly: boolean;
  readonly search: string;
}

export const NO_FILTER: MessageFilter = {
  accountId: null,
  isUnreadOnly: false,
  isImportantOnly: false,
  search: "",
};

/** The counts of one account, and the token that acknowledges exactly this state. */
export type AccountCounts = Operations["listMessages"]["response"]["accounts"][number];

export interface LoadedMessages {
  readonly messages: readonly Message[];
  readonly hasMore: boolean;
  /** All accounts, also with a filter for one account. */
  readonly counts: readonly AccountCounts[];
}

/**
 * Loads the first pages again on each refresh. So a message that disappeared at the provider also
 * disappears here, and no page has old data.
 */
export async function loadMessages(
  api: ApiClient,
  { accountId, isUnreadOnly, isImportantOnly, search }: MessageFilter,
  pageCount: number,
  signal: AbortSignal,
): Promise<LoadedMessages> {
  const filter = {
    limit: 100,
    ...(accountId !== null && { accountId }),
    ...(isUnreadOnly && { unread: true }),
    ...(isImportantOnly && { important: true }),
    ...(search !== "" && { q: search }),
  };
  // The ID is the key, because a message can move between two requests.
  const messages = new Map<string, Message>();
  let cursor: string | null = null;
  let counts: readonly AccountCounts[] = [];
  for (let page = 0; page < pageCount && (page === 0 || cursor !== null); page += 1) {
    const query: Operations["listMessages"]["query"] = {
      ...filter,
      ...(cursor !== null && { cursor }),
    };
    const answer: Operations["listMessages"]["response"] = await api.request("listMessages", {
      query,
      signal,
    });
    for (const message of answer.messages) messages.set(message.id, message);
    // The first page has the oldest state, so an acknowledgement never covers too much.
    if (page === 0) counts = answer.accounts;
    cursor = answer.nextCursor;
  }
  if (accountId !== null) {
    const all = await api.request("listMessages", { query: { limit: 1 }, signal });
    counts = [...counts, ...all.accounts.filter((item) => item.accountId !== accountId)];
  }
  return { messages: [...messages.values()], hasMore: cursor !== null, counts };
}

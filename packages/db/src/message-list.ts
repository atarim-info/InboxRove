import type { Db, Filter } from "mongodb";
import { countNewMessagesOf } from "./publish.js";
import { listAccounts } from "./account.js";
import type { MailAccountDoc, MailMessageDoc } from "./mail.js";
import { ownerCollection } from "./owner-collection.js";
import { COLLECTIONS } from "./schema.js";

/** The place of the last message of a page. The next page starts after it. */
export interface MessagePosition {
  readonly receivedAt: Date;
  readonly id: string;
}

export interface MessageQuery {
  readonly accountId?: string | undefined;
  readonly unread?: boolean | undefined;
  readonly important?: boolean | undefined;
  /** Finds messages that have all these words in the sender, the recipients or the subject. */
  readonly text?: string | undefined;
  readonly after?: MessagePosition | undefined;
  readonly limit: number;
}

/** The counts include all messages of the account, also the ones that no page shows. */
export interface AccountCounts {
  readonly account: MailAccountDoc;
  readonly newCount: number;
  readonly unreadCount: number;
  readonly totalCount: number;
}

export interface MessagePage {
  readonly messages: readonly MailMessageDoc[];
  /** Null on the last page. */
  readonly next: MessagePosition | null;
  readonly accounts: readonly AccountCounts[];
}

/** Lists messages, the newest first. Returns null if the owner has no account with this ID. */
export async function listMessages(
  db: Db,
  ownerId: string,
  { accountId, unread, important, text, after, limit }: MessageQuery,
): Promise<MessagePage | null> {
  // The accounts come first. A publication after this point can add messages to the page, but
  // it cannot make the account sequence higher than what the owner sees.
  const accounts = (await listAccounts(db, ownerId)).filter(
    ({ id }) => accountId === undefined || id === accountId,
  );
  if (accountId !== undefined && accounts.length === 0) return null;

  const [found, counts] = await Promise.all([
    findMessages(
      db,
      ownerId,
      accounts.map(({ id }) => id),
      { unread, important, text, after, limit: limit + 1 },
    ),
    Promise.all(accounts.map((account) => countMessagesOf(db, account))),
  ]);
  const messages = found.slice(0, limit);
  const last = messages.at(-1);
  return {
    messages,
    next: last && found.length > limit ? { receivedAt: last.received_at, id: last.id } : null,
    accounts: counts,
  };
}

async function countMessagesOf(db: Db, account: MailAccountDoc): Promise<AccountCounts> {
  const messages = ownerCollection<MailMessageDoc>(db, COLLECTIONS.mailMessage, account.owner_id);
  const [newCount, unreadCount, totalCount] = await Promise.all([
    countNewMessagesOf(db, account),
    messages.countDocuments({ account_id: account.id, unread: true }),
    messages.countDocuments({ account_id: account.id }),
  ]);
  return { account, newCount, unreadCount, totalCount };
}

async function findMessages(
  db: Db,
  ownerId: string,
  accountIds: readonly string[],
  { unread, important, text, after, limit }: Omit<MessageQuery, "accountId">,
): Promise<MailMessageDoc[]> {
  const search = text === undefined ? undefined : toTextSearch(text);
  // Only punctuation. No word can agree with it.
  if (search === "") return [];
  const filter: Filter<MailMessageDoc> = {
    account_id: { $in: [...accountIds] },
    ...(unread !== undefined && { unread }),
    // A message without a star usually has no such field.
    ...(important !== undefined && { is_important: important ? true : { $ne: true } }),
    ...(search !== undefined && { $text: { $search: search } }),
    ...(after && {
      // The first condition lets MongoDB start at the correct place in the index.
      received_at: { $lte: after.receivedAt },
      $or: [{ received_at: { $lt: after.receivedAt } }, { id: { $lt: after.id } }],
    }),
  };
  return ownerCollection<MailMessageDoc>(db, COLLECTIONS.mailMessage, ownerId)
    .find(filter, { sort: { received_at: -1, id: -1 }, limit })
    .toArray();
}

/**
 * MongoDB finds any of the words, or excludes a word that has a minus sign before it. In quotation
 * marks, all words are necessary, and no character has a special function.
 */
function toTextSearch(text: string): string {
  const words = text.match(/[\p{L}\p{M}\p{N}_]+/gu) ?? [];
  return words.map((word) => `"${word}"`).join(" ");
}

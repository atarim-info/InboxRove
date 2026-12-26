import { createReadOnlyImapClient, type ReadOnlyImapOptions } from "@inboxrove/connector-imap";

/** The names of the usual folders at the providers. The command LIST is not permitted. */
export const USUAL_FOLDERS = [
  "INBOX",
  "[Gmail]/All Mail",
  "[Gmail]/Drafts",
  "[Gmail]/Sent Mail",
  "[Gmail]/Spam",
  "[Gmail]/Trash",
  "Archive",
  "Bulk",
  "Draft",
  "Drafts",
  "Sent",
  "Spam",
  "Trash",
] as const;

interface FolderCounts {
  readonly messages: number;
  readonly unseen: number;
  readonly uidNext: number;
  readonly uidValidity: string;
}

export interface MailboxSnapshot {
  /** The flags of each message in the Inbox, by UID. */
  readonly flags: ReadonlyMap<number, string>;
  /** Only the folders that the server has. */
  readonly folders: ReadonlyMap<string, FolderCounts>;
}

export async function takeSnapshot(options: ReadOnlyImapOptions): Promise<MailboxSnapshot> {
  const client = createReadOnlyImapClient(options);
  await client.connect();
  try {
    const folders = new Map<string, FolderCounts>();
    for (const path of USUAL_FOLDERS) {
      const status = await client.status(path, {
        messages: true,
        unseen: true,
        uidNext: true,
        uidValidity: true,
      });
      if (!status) continue;
      const { messages, unseen, uidNext, uidValidity } = status;
      if (messages === undefined || unseen === undefined || uidNext === undefined) {
        throw new Error("The mail server did not give the counts of a folder.");
      }
      folders.set(path, { messages, unseen, uidNext, uidValidity: String(uidValidity) });
    }
    if (!folders.has("INBOX")) throw new Error("The mail server did not give the Inbox counts.");

    const flags = new Map<number, string>();
    const inbox = await client.openInbox();
    if (inbox.exists > 0) {
      const messages = client.fetch("1:*", { uid: true, flags: true }, { uid: true });
      for await (const message of messages) {
        // The server sets \Recent for each connection. It is not a change of the message.
        const names = [...(message.flags ?? [])].filter((flag) => flag !== "\\Recent");
        flags.set(message.uid, names.sort().join(" "));
      }
      if (flags.size === 0) throw new Error("The mail server did not give the flags.");
    }
    return { flags, folders };
  } finally {
    await client.logout().catch(() => client.close());
  }
}

/** Returns one sentence for each kind of change. The text has no private data. */
export function compareSnapshots(before: MailboxSnapshot, after: MailboxSnapshot): string[] {
  const changes: string[] = [];
  const missing = [...before.flags.keys()].filter((uid) => !after.flags.has(uid)).length;
  const added = [...after.flags.keys()].filter((uid) => !before.flags.has(uid)).length;
  const changed = [...before.flags].filter(
    ([uid, flags]) => after.flags.has(uid) && after.flags.get(uid) !== flags,
  ).length;
  if (missing > 0) changes.push(`Messages that are not in the Inbox now: ${missing}.`);
  if (added > 0) changes.push(`New messages in the Inbox: ${added}.`);
  if (changed > 0) changes.push(`Messages with different flags: ${changed}.`);

  for (const path of new Set([...before.folders.keys(), ...after.folders.keys()])) {
    const old = before.folders.get(path);
    const current = after.folders.get(path);
    if (!old || !current) {
      changes.push(`Folder ${path}: only in one of the two snapshots.`);
      continue;
    }
    for (const key of ["messages", "unseen", "uidNext", "uidValidity"] as const) {
      if (old[key] !== current[key]) {
        changes.push(`Folder ${path}: ${key} was ${old[key]} and is now ${current[key]}.`);
      }
    }
  }
  return changes;
}

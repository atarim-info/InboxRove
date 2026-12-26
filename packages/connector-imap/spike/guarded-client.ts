/**
 * Proof code for ADR 0002. It shows that a subclass can check every ImapFlow command before
 * the network gets it. The product guard comes in T3.2. Do not import this file from `src`.
 */
import { ImapFlow } from "imapflow";

export interface SpikeConnection {
  readonly host: string;
  readonly port: number;
  readonly user: string;
  readonly password: string;
}

export interface SpikeMessage {
  readonly uid: number;
  readonly flags: readonly string[];
  readonly headers: string;
}

interface OutgoingCommand {
  readonly tag: string;
  readonly command: string;
  readonly attributes?: unknown;
}

const ALLOWED_COMMANDS = new Set([
  "CAPABILITY",
  "ID",
  "LOGIN",
  "AUTHENTICATE",
  "NAMESPACE",
  "EXAMINE",
  "UID FETCH",
  "LOGOUT",
]);

const HEADER_NAMES = ["DATE", "FROM", "TO", "SUBJECT", "MESSAGE-ID"];

// ImapFlow marks send() and folders as internal, so its public types do not have them.
// If a new version removes one of them, this code must fail. It must not run without the guard.
const librarySend: unknown = Reflect.get(ImapFlow.prototype, "send");
if (typeof librarySend !== "function") {
  throw new Error("This ImapFlow version has no send() method. The command guard cannot work.");
}

export class SpikeImapClient extends ImapFlow {
  /** Names of the commands that passed the check. Never the arguments: they can hold a password. */
  readonly trace: string[] = [];
  readonly refused: string[] = [];

  constructor(connection: SpikeConnection) {
    super({
      host: connection.host,
      port: connection.port,
      // The local test server has no TLS certificate. The product must use `secure: true`.
      secure: false,
      doSTARTTLS: false,
      auth: { user: connection.user, pass: connection.password },
      // An empty value removes the field, so the server does not get the operating system.
      clientInfo: { name: "InboxRove", version: "", vendor: "", "support-url": "", os: "" },
      logger: false,
      // Each of these options stops a command that the library sends without a request.
      disableAutoEnable: true,
      disableAutoIdle: true,
      disableCompression: true,
      connectionTimeout: 10_000,
      greetingTimeout: 5_000,
      socketTimeout: 10_000,
    });
  }

  /** ImapFlow sends each tagged command through this method. An error here stops the command. */
  async send(data: OutgoingCommand): Promise<void> {
    const command = data.command.toUpperCase();
    if (!ALLOWED_COMMANDS.has(command)) {
      this.refused.push(command);
      throw new Error(`The command ${command} is not on the read-only list.`);
    }
    this.trace.push(command);
    await Reflect.apply(librarySend as (data: OutgoingCommand) => Promise<void>, this, [data]);
  }

  async openInboxReadOnly() {
    // mailboxOpen() sends LIST for a folder that it does not know, and LIST is not allowed.
    const folders: unknown = Reflect.get(this, "folders");
    if (!(folders instanceof Map)) {
      throw new Error("This ImapFlow version has no folder cache.");
    }
    folders.set("INBOX", { path: "INBOX" });
    return await this.mailboxOpen("INBOX", { readOnly: true });
  }
}

export async function readInboxHeaders(connection: SpikeConnection) {
  const client = new SpikeImapClient(connection);
  await client.connect();
  try {
    const mailbox = await client.openInboxReadOnly();
    const messages: SpikeMessage[] = [];
    const query = { flags: true, internalDate: true, headers: HEADER_NAMES };
    for await (const message of client.fetch("1:*", query, { uid: true })) {
      messages.push({
        uid: message.uid,
        flags: [...(message.flags ?? [])],
        headers: message.headers?.toString("utf8") ?? "",
      });
    }
    return { uidValidity: mailbox.uidValidity, messages, trace: client.trace };
  } finally {
    await client.logout();
  }
}

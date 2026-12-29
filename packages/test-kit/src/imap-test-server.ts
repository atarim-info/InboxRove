import { once } from "node:events";
import net from "node:net";

export interface TestServerMail {
  /** Raw header lines with CRLF between them. Each character is one byte. */
  readonly headers: string;
  readonly body: string;
  readonly receivedAt: Date;
  readonly unread: boolean;
}

export interface ImapTestServerOptions {
  readonly user: string;
  readonly password: string;
  /** The server reports a change number (MODSEQ) for the mailbox and searches with it. */
  readonly condstore?: boolean;
}

interface StoredMail extends TestServerMail {
  readonly modseq: number;
}

const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
const DAY_MS = 86_400_000;

const pad = (value: number): string => String(value).padStart(2, "0");
const internalDate = (date: Date): string =>
  `${pad(date.getUTCDate())}-${MONTHS[date.getUTCMonth()]}-${date.getUTCFullYear()} ` +
  `${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())} +0000`;

function selectHeaders(headers: string, names: readonly string[]): string {
  const wanted = new Set(names.map((name) => name.toLowerCase()));
  let isWanted = false;
  const lines = headers.split("\r\n").filter((line) => {
    if (!/^[ \t]/.test(line)) isWanted = wanted.has(line.split(":")[0]?.toLowerCase() ?? "");
    return isWanted;
  });
  return `${lines.map((line) => `${line}\r\n`).join("")}\r\n`;
}

/**
 * A small IMAP server with one Inbox in memory. A client can only read. The test changes the
 * mailbox directly, so no test needs a command that changes a mailbox.
 */
export class ImapTestServer {
  readonly trace: string[] = [];
  /** The number of sign-ins. A connector must not sign in again for each page. */
  signInCount = 0;
  silent = false;
  /** The server answers this command with NO. */
  refuse: string | undefined;
  /** The test can change the mailbox before the server answers a command. */
  beforeCommand: ((command: string) => void) | undefined;
  private readonly messages = new Map<number, StoredMail>();
  private readonly sockets = new Set<net.Socket>();
  private uidValidity = 1;
  private uidNext = 1;
  private modseq = 1;

  private constructor(
    private readonly options: ImapTestServerOptions,
    private readonly server: net.Server,
  ) {}

  static async start(options: ImapTestServerOptions): Promise<ImapTestServer> {
    const server = net.createServer();
    const instance = new ImapTestServer(options, server);
    server.on("connection", (socket) => instance.accept(socket));
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    return instance;
  }

  get port(): number {
    return (this.server.address() as net.AddressInfo).port;
  }

  get openConnections(): number {
    return this.sockets.size;
  }

  /** Returns the UIDs of the new messages. */
  deliver(mails: readonly TestServerMail[]): number[] {
    return mails.map((mail) => {
      const uid = this.uidNext;
      this.uidNext += 1;
      this.messages.set(uid, { ...mail, modseq: this.nextModseq() });
      return uid;
    });
  }

  setUnread(uid: number, unread: boolean): void {
    const mail = this.messages.get(uid);
    if (mail) this.messages.set(uid, { ...mail, unread, modseq: this.nextModseq() });
  }

  remove(uid: number): void {
    this.messages.delete(uid);
    this.nextModseq();
  }

  /** The server gives new UIDs to all messages, for example after a restore. */
  startNewEpoch(): void {
    const mails = [...this.messages.values()];
    this.messages.clear();
    this.uidValidity += 1;
    this.uidNext = 1;
    this.deliver(mails);
  }

  /** Closes the open connections, but the server continues. */
  dropConnections(): void {
    for (const socket of this.sockets) socket.destroy();
  }

  async close(): Promise<void> {
    this.dropConnections();
    this.server.close();
    await once(this.server, "close");
  }

  private nextModseq(): number {
    this.modseq += 1;
    return this.modseq;
  }

  private accept(socket: net.Socket): void {
    this.sockets.add(socket);
    socket.on("close", () => this.sockets.delete(socket));
    socket.on("error", () => socket.destroy());
    if (!this.silent) socket.write("* OK ready\r\n", "latin1");
    let buffer = "";
    socket.on("data", (chunk) => {
      buffer += chunk.toString("latin1");
      const lines = buffer.split("\r\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        const [tag = "", ...words] = line.split(" ");
        const command = words.join(" ");
        const isSignIn = command.startsWith("LOGIN ");
        this.trace.push(isSignIn ? "LOGIN" : command);
        if (this.silent) continue;
        this.beforeCommand?.(isSignIn ? "LOGIN" : command);
        socket.write(this.answer(tag, command), "latin1");
        if (command === "LOGOUT") socket.end();
      }
    });
  }

  private answer(tag: string, command: string): string {
    const name = /^UID \S+|^\S+/.exec(command)?.[0].toUpperCase();
    const args = command.slice(name?.length ?? 0).trim();
    const done = `${tag} OK done\r\n`;
    if (name === this.refuse) return `${tag} NO Try again later\r\n`;
    switch (name) {
      case "CAPABILITY":
        return `* CAPABILITY IMAP4rev1 NAMESPACE${this.options.condstore ? " CONDSTORE" : ""}\r\n${done}`;
      case "NAMESPACE":
        return `* NAMESPACE (("" "/")) NIL NIL\r\n${done}`;
      case "LOGIN": {
        const { user, password } = this.options;
        const words = args.replaceAll('"', "").split(" ");
        if (words[0] !== user || words[1] !== password) {
          return `${tag} NO [AUTHENTICATIONFAILED] Wrong password\r\n`;
        }
        this.signInCount += 1;
        return done;
      }
      case "EXAMINE":
        return [
          "* FLAGS (\\Seen)",
          `* ${this.messages.size} EXISTS`,
          `* OK [UIDVALIDITY ${this.uidValidity}] ok`,
          `* OK [UIDNEXT ${this.uidNext}] ok`,
          ...(this.options.condstore ? [`* OK [HIGHESTMODSEQ ${this.modseq}] ok`] : []),
          `${tag} OK [READ-ONLY] done\r\n`,
        ].join("\r\n");
      case "STATUS": {
        if (!args.startsWith("INBOX ")) return `${tag} NO No such folder\r\n`;
        const unseen = [...this.messages.values()].filter(({ unread }) => unread).length;
        return (
          `* STATUS INBOX (MESSAGES ${this.messages.size} UNSEEN ${unseen} ` +
          `UIDNEXT ${this.uidNext} UIDVALIDITY ${this.uidValidity})\r\n${done}`
        );
      }
      case "NOOP":
        return `* ${this.messages.size} EXISTS\r\n${done}`;
      case "UID SEARCH": {
        const uids = this.search(args);
        return uids
          ? `* SEARCH${uids.map((uid) => ` ${uid}`).join("")}\r\n${done}`
          : `${tag} BAD Unknown search\r\n`;
      }
      case "UID FETCH":
        return this.fetch(args) + done;
      case "LOGOUT":
        return `* BYE\r\n${done}`;
      default:
        return `${tag} BAD This server is read-only\r\n`;
    }
  }

  /** Knows the search keys that the connector uses. Each other key gives an error. */
  private search(args: string): number[] | undefined {
    const keys = /^(?:(UNSEEN) ?)?SINCE (\d{1,2})-(\w{3})-(\d{4})(?: (UNSEEN))?$/i.exec(args);
    if (!keys) return undefined;
    const [, unseenBefore, day, month, year, unseenAfter] = keys;
    const since = Date.UTC(Number(year), MONTHS.indexOf(month ?? ""), Number(day));
    const onlyUnread = Boolean(unseenBefore ?? unseenAfter);
    return [...this.messages]
      .filter(([, { receivedAt, unread }]) => {
        const receivedDay = Math.floor(receivedAt.getTime() / DAY_MS) * DAY_MS;
        return receivedDay >= since && (!onlyUnread || unread);
      })
      .map(([uid]) => uid);
  }

  private fetch(args: string): string {
    const [range = "", ...query] = args.split(" ");
    const items = query.join(" ");
    const names = /HEADER\.FIELDS \(([^)]*)\)/i.exec(items)?.[1]?.split(" ");
    const ordered = [...this.messages.keys()];
    return ordered
      .filter((uid) =>
        range.split(",").some((part) => {
          const [first = 0, last = first] = part
            .split(":")
            .map((value) => (value === "*" ? Infinity : Number(value)));
          return uid >= first && uid <= last;
        }),
      )
      .map((uid) => {
        const mail = this.messages.get(uid) as StoredMail;
        const values = [`UID ${uid}`, `FLAGS (${mail.unread ? "" : "\\Seen"})`];
        if (/INTERNALDATE/i.test(items)) {
          values.push(`INTERNALDATE "${internalDate(mail.receivedAt)}"`);
        }
        if (names) {
          const block = selectHeaders(mail.headers, names);
          values.push(`BODY[HEADER.FIELDS (${names.join(" ")})] {${block.length}}\r\n${block}`);
        }
        const length = /BODY\.PEEK\[TEXT\]<0\.(\d+)>/i.exec(items)?.[1];
        if (length) {
          const text = mail.body.slice(0, Number(length));
          values.push(`BODY[TEXT]<0> {${text.length}}\r\n${text}`);
        }
        return `* ${ordered.indexOf(uid) + 1} FETCH (${values.join(" ")})\r\n`;
      })
      .join("");
  }
}

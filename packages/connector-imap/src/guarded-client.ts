import { ImapFlow } from "imapflow";
import { CommandPolicy } from "./command-policy.js";
import type { DestinationPolicy } from "./destination-policy.js";

export interface ReadOnlyImapOptions {
  readonly host: string;
  readonly port: number;
  readonly user: string;
  readonly password: string;
  /** Decides if the client may connect to `host`. */
  readonly destinations: DestinationPolicy;
  /** Use "plaintext-for-tests" only for the local test server. The default is "tls". */
  readonly security?: "tls" | "plaintext-for-tests";
  /** The time limit for the connection, for the greeting and for a silent server. */
  readonly timeoutMs?: number;
  /** Gets the trace text of each command, without secrets. */
  readonly onCommand?: (line: string) => void;
}

/** The part of ImapFlow that InboxRove uses. The guard checks each command of these calls. */
export type ReadOnlyImapClient = Pick<
  ImapFlow,
  | "capabilities"
  | "close"
  | "connect"
  | "fetch"
  | "logout"
  | "mailbox"
  | "noop"
  | "search"
  | "status"
  | "usable"
> & {
  /** Opens INBOX with EXAMINE. */
  openInbox(): ReturnType<ImapFlow["mailboxOpen"]>;
  /** Each command that passed the guard, in order and without secrets. */
  readonly trace: readonly string[];
  /** The errors of the refused commands. Some ImapFlow functions hide the error. */
  readonly refusals: readonly Error[];
};

interface OutgoingCommand {
  readonly tag: string;
  readonly command: string;
  readonly attributes?: unknown;
}

const DEFAULT_TIMEOUT_MS = 30_000;

// ImapFlow marks send() as internal, so its public types do not have it. If a new version
// removes it, stop here. The client must not run without the guard. See ADR 0002.
const librarySend: unknown = Reflect.get(ImapFlow.prototype, "send");
if (typeof librarySend !== "function") {
  throw new Error("This ImapFlow version has no send() method. The command guard cannot work.");
}

class GuardedImapFlow extends ImapFlow {
  readonly trace: string[] = [];
  readonly refusals: Error[] = [];
  private readonly policy = new CommandPolicy();
  private readonly destinations: DestinationPolicy;
  private readonly targetHost: string;
  private readonly onCommand: ((line: string) => void) | undefined;

  constructor(options: ReadOnlyImapOptions) {
    const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    super({
      host: options.host,
      port: options.port,
      secure: options.security !== "plaintext-for-tests",
      doSTARTTLS: false,
      auth: { user: options.user, pass: options.password },
      // ImapFlow gives these to net.connect() and tls.connect().
      tls: { lookup: options.destinations.lookup, rejectUnauthorized: true },
      // An empty value removes the field, so the server does not get the operating system.
      clientInfo: { name: "InboxRove", version: "", vendor: "", "support-url": "", os: "" },
      // The library logger writes the user name.
      logger: false,
      // Without these options, the library sends commands that the policy does not permit.
      disableAutoIdle: true,
      disableCompression: true,
      disableAutoEnable: true,
      connectionTimeout: timeoutMs,
      greetingTimeout: timeoutMs,
      socketTimeout: timeoutMs,
    });
    this.destinations = options.destinations;
    this.targetHost = options.host;
    this.onCommand = options.onCommand;
    // Without a listener, a connection error stops the Node.js process. The active call and
    // each later call also reject, so the caller gets the error there.
    this.on("error", () => undefined);
  }

  override async connect(): Promise<void> {
    this.destinations.checkHost(this.targetHost);
    await super.connect();
  }

  /** ImapFlow sends each tagged command through this method. An error here stops the command. */
  async send(data: OutgoingCommand): Promise<void> {
    this.checkConnectedAddress();
    let line: string;
    try {
      line = this.policy.check(data.command, data.attributes);
    } catch (error) {
      this.refuse(data.command, error as Error);
      throw error;
    }
    this.trace.push(line);
    this.onCommand?.(line);
    await Reflect.apply(librarySend as (data: OutgoingCommand) => Promise<void>, this, [data]);
  }

  async openInbox() {
    // For a folder that it does not know, mailboxOpen() sends LIST, which is not permitted.
    const folders: unknown = Reflect.get(this, "folders");
    if (!(folders instanceof Map)) throw new Error("This ImapFlow version has no folder cache.");
    folders.set("INBOX", { path: "INBOX" });
    // With OBJECTID, ImapFlow adds EMAILID to each fetch. That item is not permitted.
    this.capabilities.delete("OBJECTID");
    return await this.mailboxOpen("INBOX", { readOnly: true });
  }

  /** `lookup` checked the address already. This stops if a library version does not use it. */
  private checkConnectedAddress(): void {
    const socket: unknown = Reflect.get(this, "socket");
    const address: unknown = socket ? Reflect.get(socket, "remoteAddress") : undefined;
    if (typeof address !== "string") return;
    try {
      this.destinations.checkAddress(address);
    } catch (error) {
      this.close();
      throw error;
    }
  }

  private refuse(command: string, error: Error): void {
    this.refusals.push(error);
    // ImapFlow itself tries LIST after the login if the server has no NAMESPACE. It continues
    // correctly after the refusal. Any other refusal is a defect, so close the connection.
    // The delay lets the caller get the guard error first, not a "connection closed" error.
    if (command.toUpperCase() !== "LIST") setImmediate(() => this.close());
  }
}

export function createReadOnlyImapClient(options: ReadOnlyImapOptions): ReadOnlyImapClient {
  return new GuardedImapFlow(options);
}

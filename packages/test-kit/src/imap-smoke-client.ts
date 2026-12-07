import net from "node:net";

export interface ImapConfig {
  readonly host: string;
  readonly port: number;
  readonly user: string;
  readonly password: string;
  readonly timeoutMs?: number;
}

export interface ImapSmokeSummary {
  readonly exists: number;
  readonly uids: readonly number[];
  readonly fetchedHeaders: readonly string[];
  readonly seenCount: number;
  readonly commandsSent: readonly string[];
}

class LineSocket {
  private readonly socket: net.Socket;
  private buffer = "";
  private waiter: ((chunk: string) => void) | null = null;
  private errorWaiter: ((err: Error) => void) | null = null;

  constructor(host: string, port: number, timeoutMs: number) {
    this.socket = net.createConnection({ host, port });
    this.socket.setTimeout(timeoutMs);
    this.socket.on("data", (data) => {
      this.buffer += data.toString("utf8");
      if (this.waiter) {
        const resolve = this.waiter;
        this.waiter = null;
        this.errorWaiter = null;
        resolve(this.buffer);
      }
    });
    this.socket.on("error", (err) => {
      if (this.errorWaiter) {
        const reject = this.errorWaiter;
        this.waiter = null;
        this.errorWaiter = null;
        reject(err);
      }
    });
    this.socket.on("timeout", () => {
      if (this.errorWaiter) {
        const reject = this.errorWaiter;
        this.waiter = null;
        this.errorWaiter = null;
        reject(new Error("IMAP socket timeout"));
      }
    });
  }

  private waitMore(): Promise<string> {
    return new Promise((resolve, reject) => {
      this.waiter = resolve;
      this.errorWaiter = reject;
    });
  }

  async readUntil(predicate: (buf: string) => boolean): Promise<string> {
    while (!predicate(this.buffer)) {
      await this.waitMore();
    }
    const out = this.buffer;
    this.buffer = "";
    return out;
  }

  write(text: string): void {
    this.socket.write(text, "utf8");
  }

  close(): void {
    this.socket.destroy();
  }
}

export async function runReadOnlyImapSmoke(config: ImapConfig): Promise<ImapSmokeSummary> {
  const client = new LineSocket(config.host, config.port, config.timeoutMs ?? 10_000);
  const commandsSent: string[] = [];
  let tagNum = 1;

  const send = async (command: string, logLabel = command): Promise<string> => {
    const tag = `A${String(tagNum++).padStart(3, "0")}`;
    commandsSent.push(logLabel);
    client.write(`${tag} ${command}\r\n`);
    const tagRegex = new RegExp(`(^|\\r\\n)${tag} (OK|NO|BAD)[^\\r\\n]*\\r\\n`);
    const response = await client.readUntil((buf) => tagRegex.test(buf));
    const statusMatch = response.match(new RegExp(`${tag} (OK|NO|BAD)([^\\r\\n]*)`));
    if (!statusMatch || statusMatch[1] !== "OK") {
      throw new Error(`IMAP command failed (${logLabel}): ${statusMatch?.[0] ?? response}`);
    }
    return response;
  };

  try {
    await client.readUntil((buf) => buf.includes("\r\n"));
    await send(`LOGIN "${config.user}" "${config.password}"`, "LOGIN <redacted>");
    const examineResp = await send("EXAMINE INBOX");
    const existsMatch = examineResp.match(/\* (\d+) EXISTS/i);
    const exists = existsMatch ? Number(existsMatch[1]) : 0;

    const searchResp = await send("UID SEARCH ALL");
    const searchLine = searchResp
      .split("\r\n")
      .find((line) => line.toUpperCase().startsWith("* SEARCH"));
    const uids = searchLine
      ? searchLine
          .replace(/^\* SEARCH\s*/i, "")
          .trim()
          .split(/\s+/)
          .filter(Boolean)
          .map((n) => Number(n))
      : [];

    const fetchedHeaders: string[] = [];
    let seenCount = 0;

    if (uids.length > 0) {
      const slice = uids.slice(0, 10).join(",");
      const fetchResp = await send(
        `UID FETCH ${slice} (FLAGS INTERNALDATE BODY.PEEK[HEADER.FIELDS (DATE FROM TO SUBJECT MESSAGE-ID)])`,
      );
      const blocks = fetchResp.split(/\* \d+ FETCH /i).slice(1);
      for (const block of blocks) {
        if (/\\Seen/i.test(block)) {
          seenCount += 1;
        }
        fetchedHeaders.push(block);
      }
    }

    await send("LOGOUT");
    return {
      exists,
      uids,
      fetchedHeaders,
      seenCount,
      commandsSent,
    };
  } finally {
    client.close();
  }
}

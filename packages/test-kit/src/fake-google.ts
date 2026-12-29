import { createHash } from "node:crypto";

export interface FakeGmailMail {
  /** Raw header lines with CRLF between them. */
  readonly headers: string;
  readonly body: string;
  readonly receivedAt: Date;
  readonly unread: boolean;
  /** The parts of the message in the format `full`. Without it, `body` is the only part. */
  readonly payload?: object;
}

interface StoredMail extends FakeGmailMail {
  readonly labels: ReadonlySet<string>;
}

interface Change {
  readonly historyId: number;
  readonly record: object;
}

/** A failure that the next Gmail request gets. */
export interface FakeFailure {
  readonly status: number;
  readonly reason?: string;
  readonly headers?: Record<string, string>;
}

const SCOPE = "https://www.googleapis.com/auth/gmail.readonly";
const PAGE_SIZE = 500;

/** The Google sign-in and one Gmail account, in memory. Give `fetch` to the connector. */
export class FakeGoogle {
  readonly clientId = "fake-client-id";
  readonly clientSecret = "fake-client-secret";
  readonly refreshToken = "fake-refresh-token";
  /** The method and the address of each request. It has no token. */
  readonly trace: string[] = [];
  email = "owner@example.test";
  scope = SCOPE;
  silent = false;
  /** The next requests to the Gmail API fail with these values. */
  readonly failures: FakeFailure[] = [];
  private readonly mails = new Map<string, StoredMail>();
  private readonly codes = new Map<string, { challenge: string; redirectUri: string }>();
  private changes: Change[] = [];
  private historyId = 100;
  private firstHistoryId = 100;
  private nextId = 1;
  private accessToken = "fake-access-token-1";

  /** What the page of Google does after the owner agrees. Returns the code for the callback. */
  approve(authorizationUrl: string): { readonly code: string; readonly state: string } {
    const { searchParams } = new URL(authorizationUrl);
    const code = `fake-code-${this.nextId++}`;
    this.codes.set(code, {
      challenge: searchParams.get("code_challenge") ?? "",
      redirectUri: searchParams.get("redirect_uri") ?? "",
    });
    return { code, state: searchParams.get("state") ?? "" };
  }

  deliver(mails: readonly FakeGmailMail[]): string[] {
    return mails.map((mail) => {
      const id = `m${this.nextId++}`;
      const labels = new Set(["INBOX", ...(mail.unread ? ["UNREAD"] : [])]);
      this.mails.set(id, { ...mail, labels });
      this.change({ messagesAdded: [{ message: { id } }] });
      return id;
    });
  }

  setLabel(id: string, label: string, isOn: boolean): void {
    const mail = this.mails.get(id);
    if (!mail) return;
    const labels = new Set(mail.labels);
    if (isOn) labels.add(label);
    else labels.delete(label);
    this.mails.set(id, { ...mail, labels });
    this.change({
      [isOn ? "labelsAdded" : "labelsRemoved"]: [{ message: { id }, labelIds: [label] }],
    });
  }

  remove(id: string): void {
    this.mails.delete(id);
    this.change({ messagesDeleted: [{ message: { id } }] });
  }

  /** Google keeps the changes only for some days. */
  forgetHistory(): void {
    this.changes = [];
    this.firstHistoryId = ++this.historyId;
  }

  readonly fetch: typeof fetch = async (input, init) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    this.trace.push(`${method} ${url.href}`);
    const signal = init?.signal;
    signal?.throwIfAborted();
    if (this.silent) {
      await new Promise<never>((_resolve, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason as Error), { once: true });
      });
    }
    if (url.href === "https://oauth2.googleapis.com/token") {
      return this.token(new URLSearchParams(String(init?.body)));
    }
    if (new Headers(init?.headers).get("authorization") !== `Bearer ${this.accessToken}`) {
      return json(401, { error: { code: 401 } });
    }
    const failure = this.failures.shift();
    if (failure) {
      const error = { code: failure.status, errors: [{ reason: failure.reason }] };
      return json(failure.status, { error }, failure.headers);
    }
    return this.api(url);
  };

  private change(record: object): void {
    this.changes.push({ historyId: ++this.historyId, record });
  }

  private token(form: URLSearchParams): Response {
    if (
      form.get("client_id") !== this.clientId ||
      form.get("client_secret") !== this.clientSecret
    ) {
      return json(401, { error: "invalid_client" });
    }
    const answer = { access_token: this.accessToken, scope: this.scope, expires_in: 3_599 };
    if (form.get("grant_type") === "refresh_token") {
      return form.get("refresh_token") === this.refreshToken
        ? json(200, answer)
        : json(400, { error: "invalid_grant" });
    }
    const code = form.get("code") ?? "";
    const known = this.codes.get(code);
    this.codes.delete(code);
    const verifier = form.get("code_verifier") ?? "";
    const challenge = createHash("sha256").update(verifier).digest("base64url");
    if (known?.challenge !== challenge || known.redirectUri !== form.get("redirect_uri")) {
      return json(400, { error: "invalid_grant" });
    }
    return json(200, { ...answer, refresh_token: this.refreshToken });
  }

  private api(url: URL): Response {
    const path = url.pathname.replace("/gmail/v1/users/me/", "");
    const first = Number(url.searchParams.get("pageToken") ?? "0");
    if (path === "profile") {
      return json(200, { emailAddress: this.email, historyId: String(this.historyId) });
    }
    if (path === "messages") {
      const found = [...this.mails]
        .filter(([, { labels }]) => labels.has("INBOX"))
        .sort(([, a], [, b]) => b.receivedAt.getTime() - a.receivedAt.getTime())
        .map(([id]) => ({ id, threadId: id }));
      return json(200, { messages: found.slice(first, first + PAGE_SIZE), ...more(first, found) });
    }
    if (path === "history") {
      const start = Number(url.searchParams.get("startHistoryId"));
      if (start < this.firstHistoryId) return json(404, { error: { code: 404 } });
      const found = this.changes.filter(({ historyId }) => historyId > start);
      return json(200, {
        historyId: String(this.historyId),
        ...(found.length > 0 && {
          history: found.slice(first, first + PAGE_SIZE).map(({ record }) => record),
        }),
        ...more(first, found),
      });
    }
    const id = path.replace("messages/", "");
    const mail = this.mails.get(id);
    if (!mail) return json(404, { error: { code: 404 } });
    if (url.searchParams.get("format") === "full") {
      return json(200, { id, payload: mail.payload ?? plainPayload(mail) });
    }
    const wanted = url.searchParams.getAll("metadataHeaders").map((name) => name.toLowerCase());
    return json(200, {
      id,
      labelIds: [...mail.labels],
      // Google leaves it out with the narrower scope `gmail.metadata`.
      ...(this.scope === SCOPE && {
        snippet: mail.body.slice(0, 200).replaceAll("&", "&amp;").replaceAll("'", "&#39;"),
      }),
      internalDate: String(mail.receivedAt.getTime()),
      payload: {
        headers: headersOf(mail).filter(({ name }) => wanted.includes(name.toLowerCase())),
      },
    });
  }
}

const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers });

const plainPayload = (mail: FakeGmailMail) => ({
  mimeType: "text/plain",
  filename: "",
  headers: headersOf(mail),
  body: { data: Buffer.from(mail.body, "utf8").toString("base64url") },
});

const more = (first: number, rows: readonly unknown[]) =>
  rows.length > first + PAGE_SIZE ? { nextPageToken: String(first + PAGE_SIZE) } : {};

function headersOf({ headers }: FakeGmailMail) {
  return headers
    .replace(/\r\n[ \t]+/g, " ")
    .split("\r\n")
    .map((line) => {
      const colon = line.indexOf(":");
      return { name: line.slice(0, colon), value: line.slice(colon + 1).trim() };
    });
}

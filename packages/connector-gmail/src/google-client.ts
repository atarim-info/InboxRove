import { ConnectorError } from "@inboxrove/connector-contract";

const API = "https://gmail.googleapis.com";
export const TOKEN_URL = "https://oauth2.googleapis.com/token";

/** AGENTS.md permits only these methods. The Gmail connector uses four of them. */
const READ_PATHS = [
  /^\/gmail\/v1\/users\/me\/profile$/,
  /^\/gmail\/v1\/users\/me\/messages$/,
  /^\/gmail\/v1\/users\/me\/history$/,
];
/** `full` has the text of the message. Only `GmailConnector.readText()` asks for it. */
const MESSAGE_FORMATS = new Set(["metadata", "full"]);
const MESSAGE_PATH = /^\/gmail\/v1\/users\/me\/messages\/[\w-]+$/;

/** Node.js error codes for a name without an address. */
const DNS_CODES = new Set(["ENOTFOUND", "EAI_AGAIN", "ENODATA"]);
const TLS_CODE = /^(ERR_TLS|ERR_SSL|CERT_|DEPTH_ZERO|SELF_SIGNED|UNABLE_TO_)/;

export interface GoogleClientOptions {
  /** Tests give a server in memory. */
  readonly fetch?: typeof fetch;
}

/** A request that is not on the read-only list. It is a defect of InboxRove. */
export class ForbiddenRequestError extends Error {
  override readonly name = "ForbiddenRequestError";
}

export type Query = readonly (readonly [name: string, value: string])[];

/** Sends requests to Google. It can only read mail and get tokens. */
export class GoogleClient {
  readonly #fetch: typeof fetch;

  constructor(options: GoogleClientOptions) {
    this.#fetch = options.fetch ?? fetch;
  }

  /** Returns undefined for the status 404. Its meaning is different for each method. */
  async read(
    path: string,
    query: Query,
    accessToken: string,
    signal: AbortSignal,
  ): Promise<unknown> {
    const url = new URL(path, API);
    for (const [name, value] of query) url.searchParams.append(name, value);
    const isMessage =
      MESSAGE_PATH.test(url.pathname) &&
      MESSAGE_FORMATS.has(url.searchParams.getAll("format").join());
    if (url.origin !== API || !(isMessage || READ_PATHS.some((item) => item.test(url.pathname)))) {
      throw new ForbiddenRequestError("This Gmail request is not on the read-only list");
    }
    const headers = { authorization: `Bearer ${accessToken}`, accept: "application/json" };
    const { response, body } = await this.#send(url.href, { method: "GET", headers }, signal);
    if (response.ok) return body;
    if (response.status === 404) return undefined;
    throw apiError(response, body);
  }

  async requestToken(fields: Record<string, string>, signal: AbortSignal): Promise<unknown> {
    const request = { method: "POST", body: new URLSearchParams(fields) };
    const { response, body } = await this.#send(TOKEN_URL, request, signal);
    if (response.ok) return body;
    const code = (body as { error?: unknown } | undefined)?.error;
    if (code === "invalid_grant") throw new ConnectorError("auth_failed");
    // The client ID or the client secret is wrong, so a new sign-in does not help.
    if (code === "invalid_client" || code === "unauthorized_client") {
      throw new ConnectorError("unsupported");
    }
    throw statusError(response);
  }

  async #send(url: string, init: RequestInit, signal: AbortSignal) {
    try {
      const response = await this.#fetch(url, { ...init, signal, redirect: "error" });
      const text = await response.text();
      return { response, body: response.ok ? (JSON.parse(text) as unknown) : tryParse(text) };
    } catch (error) {
      if (signal.aborted) throw error;
      throw new ConnectorError(networkCode(error));
    }
  }
}

function tryParse(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

function networkCode(error: unknown) {
  const { cause } = (error ?? {}) as { cause?: { code?: unknown } };
  const code = String(cause?.code ?? "");
  if (DNS_CODES.has(code)) return "dns_failed";
  if (TLS_CODE.test(code)) return "tls_failed";
  if (code === "ETIMEDOUT" || code === "UND_ERR_CONNECT_TIMEOUT") return "timeout";
  return "unavailable";
}

/** Google uses the status 403 for a quota, for a missing permission and for a rule of an admin. */
function apiError(response: Response, body: unknown): ConnectorError {
  const { error } = (body ?? {}) as {
    error?: { errors?: { reason?: unknown }[]; details?: { reason?: unknown }[] };
  };
  const reasons = [...(error?.errors ?? []), ...(error?.details ?? [])].map(({ reason }) =>
    String(reason),
  );
  if (response.status === 401) return new ConnectorError("auth_failed");
  if (response.status === 403) {
    if (reasons.some((reason) => /rate_?limit|quota|dailyLimit/i.test(reason))) {
      return limited(response);
    }
    const isScopeMissing = reasons.some((reason) => /insufficientPermissions|SCOPE/i.test(reason));
    return new ConnectorError(isScopeMissing ? "auth_failed" : "unsupported");
  }
  return statusError(response);
}

function statusError(response: Response): ConnectorError {
  return response.status === 429 ? limited(response) : new ConnectorError("unavailable");
}

function limited(response: Response): ConnectorError {
  const seconds = Number(response.headers.get("retry-after") ?? "");
  return new ConnectorError("rate_limited", seconds > 0 ? { retryAfterMs: seconds * 1_000 } : {});
}

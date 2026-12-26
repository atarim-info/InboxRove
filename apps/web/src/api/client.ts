import { OPERATIONS, type ErrorBody, type ErrorCode, type Operations } from "@inboxrove/api-types";

type OperationName = keyof Operations;

/** The parts of a request that the API description names: `params`, `query` and `body`. */
type RequestInput<Name extends OperationName> = Omit<Operations[Name], "response">;

interface RequestOptions {
  readonly signal?: AbortSignal;
}

type RequestArguments<Name extends OperationName> =
  Record<never, never> extends RequestInput<Name>
    ? [input?: RequestInput<Name> & RequestOptions]
    : [input: RequestInput<Name> & RequestOptions];

export interface ApiClient {
  request<Name extends OperationName>(
    name: Name,
    ...args: RequestArguments<Name>
  ): Promise<Operations[Name]["response"]>;
}

export interface ApiClientOptions {
  readonly fetch: typeof fetch;
  /** Called when the server says that there is no session. */
  readonly onUnauthenticated: () => void;
}

/** `network_error`: no answer. `invalid_response`: the answer is not from the API. */
export type ApiErrorCode = ErrorCode | "network_error" | "invalid_response";

export class ApiRequestError extends Error {
  readonly code: ApiErrorCode;
  /** The HTTP status, or null when the server did not answer. */
  readonly status: number | null;
  readonly retryable: boolean;

  constructor(code: ApiErrorCode, status: number | null, retryable: boolean) {
    super(`API request failed: ${code}`);
    this.name = "ApiRequestError";
    this.code = code;
    this.status = status;
    this.retryable = retryable;
  }
}

interface AnyInput extends RequestOptions {
  readonly params?: Record<string, string>;
  readonly query?: Record<string, string | number | boolean | undefined>;
  readonly body?: unknown;
}

function buildPath(template: string, { params = {}, query = {} }: AnyInput): string {
  const path = template.replace(/\{(\w+)\}/g, (_match, name: string) =>
    encodeURIComponent(params[name] ?? ""),
  );
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) {
    if (value !== undefined) search.set(name, String(value));
  }
  return search.size > 0 ? `${path}?${search}` : path;
}

async function readAnswer(response: Response): Promise<unknown> {
  if (response.status === 204) return undefined;
  let body: unknown;
  try {
    body = await response.json();
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") throw err;
    throw new ApiRequestError("invalid_response", response.status, response.status >= 500);
  }
  if (response.ok) return body;

  const { code, retryable } = (body ?? {}) as Partial<ErrorBody>;
  if (typeof code !== "string") {
    throw new ApiRequestError("invalid_response", response.status, response.status >= 500);
  }
  throw new ApiRequestError(code, response.status, retryable === true);
}

/**
 * Calls the API with the types from docs/api/openapi.yaml. It keeps the CSRF token (a value that
 * shows the server that this page sent the request) in memory only, and never in browser storage.
 */
export function createApiClient(options: ApiClientOptions): ApiClient {
  let csrfToken: string | null = null;

  const send = async (name: OperationName, input: AnyInput): Promise<unknown> => {
    const { method, path } = OPERATIONS[name];
    const headers: Record<string, string> = { accept: "application/json" };
    if (input.body !== undefined) headers["content-type"] = "application/json";
    if (method !== "GET" && csrfToken) headers["x-csrf-token"] = csrfToken;

    let response: Response;
    try {
      response = await options.fetch(buildPath(path, input), {
        method,
        headers,
        credentials: "same-origin",
        ...(input.body === undefined ? {} : { body: JSON.stringify(input.body) }),
        ...(input.signal ? { signal: input.signal } : {}),
      });
    } catch (err) {
      if (input.signal?.aborted) throw err;
      throw new ApiRequestError("network_error", null, true);
    }

    try {
      const answer = await readAnswer(response);
      if (name === "login" || name === "getSession") {
        ({ csrfToken } = answer as Operations["getSession"]["response"]);
      }
      return answer;
    } catch (err) {
      if (err instanceof ApiRequestError && err.code === "unauthenticated") {
        csrfToken = null;
        options.onUnauthenticated();
      }
      throw err;
    }
  };

  const request = async (name: OperationName, input: AnyInput = {}): Promise<unknown> => {
    try {
      return await send(name, input);
    } catch (err) {
      const isRefused = err instanceof ApiRequestError && err.code === "csrf_rejected";
      if (!isRefused || name === "login") throw err;
      // A login in another tab makes a new session, and the token of this tab is then too old.
      // The server refused the request before it changed data, so a second attempt is safe.
      const oldToken = csrfToken;
      await send("getSession", input.signal ? { signal: input.signal } : {});
      if (csrfToken === oldToken) throw err;
      return send(name, input);
    }
  };

  return { request: request as ApiClient["request"] };
}

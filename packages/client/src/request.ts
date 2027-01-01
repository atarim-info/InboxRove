import type { ErrorBody, ErrorCode, Operations } from "@inboxrove/api-types";

export type OperationName = keyof Operations;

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

/** The input of any operation, after the types checked it. */
export interface AnyInput extends RequestOptions {
  readonly params?: Record<string, string>;
  readonly query?: Record<string, string | number | boolean | undefined>;
  readonly body?: unknown;
}

/** The path with its parameters and the query. */
export function buildPath(template: string, { params = {}, query = {} }: AnyInput): string {
  const path = template.replace(/\{(\w+)\}/g, (_match, name: string) =>
    encodeURIComponent(params[name] ?? ""),
  );
  const search = new URLSearchParams();
  for (const [name, value] of Object.entries(query)) {
    if (value !== undefined) search.set(name, String(value));
  }
  return search.size > 0 ? `${path}?${search}` : path;
}

/** Returns the data of an answer, or throws an `ApiRequestError`. */
export async function readAnswer(response: Response): Promise<unknown> {
  if (response.status === 204) return undefined;
  let body: unknown;
  try {
    body = await response.json();
  } catch (err) {
    // The JavaScript engine of a phone has no DOMException.
    if (err instanceof Error && err.name === "AbortError") throw err;
    throw new ApiRequestError("invalid_response", response.status, response.status >= 500);
  }
  if (response.ok) return body;

  const { code, retryable } = (body ?? {}) as Partial<ErrorBody>;
  if (typeof code !== "string") {
    throw new ApiRequestError("invalid_response", response.status, response.status >= 500);
  }
  throw new ApiRequestError(code, response.status, retryable === true);
}

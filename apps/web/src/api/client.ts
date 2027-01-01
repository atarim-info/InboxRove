import { OPERATIONS, type Operations } from "@inboxrove/api-types";
import {
  ApiRequestError,
  buildPath,
  readAnswer,
  type AnyInput,
  type ApiClient,
  type OperationName,
} from "@inboxrove/client";

export interface ApiClientOptions {
  readonly fetch: typeof fetch;
  /** Called when the server says that there is no session. */
  readonly onUnauthenticated: () => void;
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

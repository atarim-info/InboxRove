import { once } from "node:events";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { loadApiOperations, type ApiOperation } from "./api-contract.js";

/** The mock server refuses this password, so that a client can show the login error. */
export const MOCK_WRONG_PASSWORD = "wrong-password";

const COOKIE = "inboxrove_session=mock-session";
const CSRF_TOKEN = "example-csrf-token";

const ERRORS = {
  invalid_request: 400,
  invalid_credentials: 401,
  unauthenticated: 401,
  csrf_rejected: 403,
  not_found: 404,
} as const;

async function readBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  for await (const chunk of request) chunks.push(chunk as Buffer);
  const text = Buffer.concat(chunks).toString("utf8");
  if (text === "") return undefined;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    // No schema accepts this value, so the request gets a 400.
    return Symbol.for("invalid JSON");
  }
}

function send(response: ServerResponse, status: number, body?: unknown): void {
  response.statusCode = status;
  response.setHeader("cache-control", "no-store");
  if (body === undefined) {
    response.end();
    return;
  }
  const isText = typeof body === "string";
  response.setHeader(
    "content-type",
    `${isText ? "text/plain" : "application/json"}; charset=utf-8`,
  );
  response.end(isText ? body : JSON.stringify(body));
}

function sendError(response: ServerResponse, code: keyof typeof ERRORS): void {
  send(response, ERRORS[code], {
    code,
    message: `Mock server: ${code}`,
    retryable: false,
    requestId: "mock-request",
  });
}

function findOperation(operations: ApiOperation[], method: string, path: string) {
  const parts = path.split("/");
  return operations.find((operation) => {
    const names = operation.path.split("/");
    return (
      operation.method === method &&
      names.length === parts.length &&
      names.every((name, i) => name === parts[i] || (name.startsWith("{") && parts[i] !== ""))
    );
  });
}

/**
 * A server for web development without a database. It answers with the examples from
 * docs/api/openapi.yaml, also for routes that the real server does not have yet. It has the
 * same sign-in and CSRF rules, but it accepts any password except MOCK_WRONG_PASSWORD.
 */
export async function startMockApi(port = 0) {
  const operations = loadApiOperations();

  const handle = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const { method = "GET", headers } = request;
    const { pathname } = new URL(request.url ?? "/", "http://localhost");
    const body = await readBody(request);
    const operation = findOperation(operations, method, pathname);
    const isSignedIn = headers.cookie?.split("; ").includes(COOKIE) ?? false;

    if (!operation?.isPublic) {
      if (!isSignedIn) return sendError(response, "unauthenticated");
      if (method !== "GET" && headers["x-csrf-token"] !== CSRF_TOKEN) {
        return sendError(response, "csrf_rejected");
      }
    }
    if (!operation) return sendError(response, "not_found");
    if (operation.checkRequest(body).length > 0) return sendError(response, "invalid_request");

    if (operation.id === "login") {
      if ((body as { password: string }).password === MOCK_WRONG_PASSWORD) {
        return sendError(response, "invalid_credentials");
      }
      response.setHeader("set-cookie", `${COOKIE}; Path=/; HttpOnly; SameSite=Lax`);
    }
    if (operation.id === "logout") {
      response.setHeader("set-cookie", "inboxrove_session=; Path=/; HttpOnly; Max-Age=0");
    }
    send(response, operation.successStatus, operation.responseExample);
  };

  const server = createServer((request, response) => {
    handle(request, response).catch(() => response.destroy());
  });
  // Only this computer can use the mock server.
  server.listen(port, "127.0.0.1");
  await once(server, "listening");
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close: async () => {
      server.closeAllConnections();
      server.close();
      await once(server, "close");
    },
  };
}

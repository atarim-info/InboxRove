import type { AppLogger } from "@inboxrove/core";
import { isDatabaseUnavailable } from "@inboxrove/db";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";

/** All errors of the API. docs/api/errors.md lists the same codes. */
export const API_ERRORS = {
  invalid_request: { status: 400, message: "The request is not valid.", retryable: false },
  host_not_allowed: {
    status: 400,
    message: "InboxRove may not connect to this mail server. See the setting IMAP_ALLOWED_HOSTS.",
    retryable: false,
  },
  google_not_configured: {
    status: 400,
    message: "InboxRove is not registered at Google. See the setting GMAIL_OAUTH_CLIENT_ID.",
    retryable: false,
  },
  phone_not_configured: {
    status: 400,
    message: "InboxRove has no address for phones. See the setting PHONE_URL.",
    retryable: false,
  },
  unauthenticated: { status: 401, message: "Sign in to continue.", retryable: false },
  invalid_credentials: { status: 401, message: "The password is not correct.", retryable: false },
  invalid_pairing_code: {
    status: 401,
    message: "The code is wrong, used or too old. Make a new one on the InboxRove web page.",
    retryable: false,
  },
  csrf_rejected: {
    status: 403,
    message: "The request did not come from the InboxRove web page. Reload the page.",
    retryable: false,
  },
  not_found: { status: 404, message: "Not found.", retryable: false },
  stale_generation: {
    status: 409,
    message: "The account changed. Load it again, then repeat the action.",
    retryable: false,
  },
  rate_limited: { status: 429, message: "Too many attempts. Try again later.", retryable: true },
  internal_error: { status: 500, message: "Something went wrong.", retryable: false },
  worker_inactive: {
    status: 503,
    message: "The worker does not run, so InboxRove reads no new mail.",
    retryable: true,
  },
  service_unavailable: {
    status: 503,
    message: "InboxRove cannot reach its database. Try again later.",
    retryable: true,
  },
} as const;

export type ErrorCode = keyof typeof API_ERRORS;

/** Throw this in a route or in a function that a route calls. */
export class ApiError extends Error {
  constructor(readonly code: ErrorCode) {
    super(API_ERRORS[code].message);
    this.name = "ApiError";
  }
}

export function sendError(
  request: FastifyRequest,
  reply: FastifyReply,
  code: ErrorCode,
): FastifyReply {
  const { status, message, retryable } = API_ERRORS[code];
  return reply.code(status).send({ code, message, retryable, requestId: request.id });
}

/**
 * Fastify marks its own errors with FST_, such as a body that is not valid JSON.
 * Do not trust statusCode alone. A mail provider library can set it too.
 */
function isInvalidRequest(err: unknown): boolean {
  const { code, statusCode } = (err ?? {}) as { code?: unknown; statusCode?: unknown };
  return (
    typeof code === "string" &&
    code.startsWith("FST_") &&
    typeof statusCode === "number" &&
    statusCode >= 400 &&
    statusCode < 500
  );
}

/** Gives every error of the app the same form. The cause goes only to the log. */
export function registerErrors(app: FastifyInstance, logger: AppLogger): void {
  app.setNotFoundHandler((request, reply) => sendError(request, reply, "not_found"));
  app.setErrorHandler((err: unknown, request, reply) => {
    if (err instanceof ApiError) {
      return sendError(request, reply, err.code);
    }
    if (isInvalidRequest(err)) {
      return sendError(request, reply, "invalid_request");
    }
    logger.error({ requestId: request.id, err }, "Request failed");
    return sendError(
      request,
      reply,
      isDatabaseUnavailable(err) ? "service_unavailable" : "internal_error",
    );
  });
}

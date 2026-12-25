import type { FastifyReply, FastifyRequest } from "fastify";

const ERRORS = {
  invalid_request: { status: 400, message: "The request is not valid.", retryable: false },
  unauthenticated: { status: 401, message: "Sign in to continue.", retryable: false },
  invalid_credentials: { status: 401, message: "The password is not correct.", retryable: false },
  csrf_rejected: {
    status: 403,
    message: "The request did not come from the InboxRove web page. Reload the page.",
    retryable: false,
  },
  not_found: { status: 404, message: "Not found.", retryable: false },
  rate_limited: { status: 429, message: "Too many attempts. Try again later.", retryable: true },
  internal_error: { status: 500, message: "Something went wrong.", retryable: false },
} as const;

export type ErrorCode = keyof typeof ERRORS;

export function sendError(
  request: FastifyRequest,
  reply: FastifyReply,
  code: ErrorCode,
): FastifyReply {
  const { status, message, retryable } = ERRORS[code];
  return reply.code(status).send({ code, message, retryable, requestId: request.id });
}

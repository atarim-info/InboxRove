import {
  CONNECT_DEVICE_ROUTE,
  DEVICE_HEADERS,
  DEVICE_ROUTES,
  createRequestId,
  type AppLogger,
} from "@inboxrove/core";
import rateLimit from "@fastify/rate-limit";
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from "fastify";

export interface BffOptions {
  /** The origin of the API, for example `http://api:3000`. */
  readonly apiUrl: string;
  /** Networks of the proxies, such as Traefik, that tell the address of the phone. */
  readonly trustedProxies: readonly string[];
  readonly logger: AppLogger;
  readonly timeoutMs?: number;
}

const MAX_BODY_BYTES = 16 * 1024;
const REQUESTS_PER_MINUTE = 240;
const CONNECTS_PER_MINUTE = 5;
const UUID = "^[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}$";

const ERRORS = {
  invalid_request: { status: 400, message: "The request is not valid.", retryable: false },
  unauthenticated: { status: 401, message: "Sign in to continue.", retryable: false },
  not_found: { status: 404, message: "Not found.", retryable: false },
  rate_limited: { status: 429, message: "Too many attempts. Try again later.", retryable: true },
  service_unavailable: {
    status: 503,
    message: "InboxRove does not answer now. Try again later.",
    retryable: true,
  },
} as const;

/** The same form as the errors of the API. See docs/api/errors.md. */
function sendError(request: FastifyRequest, reply: FastifyReply, code: keyof typeof ERRORS) {
  const { status, message, retryable } = ERRORS[code];
  return reply.code(status).send({ code, message, retryable, requestId: request.id });
}

// Nothing else goes through, for example no cookie, no `Origin` and no address of the phone.
const REQUEST_HEADERS = [...Object.values(DEVICE_HEADERS), "content-type"];
const RESPONSE_HEADERS = ["content-type", "retry-after"];

/**
 * BFF (backend for frontend): a small server that only the phone app uses. It has no secret, no
 * database and no session. It sends the permitted routes to the API, and the API checks the
 * signature of the phone again. So a break-in here does not give access to the mail.
 */
export async function buildBff(options: BffOptions): Promise<FastifyInstance> {
  const { apiUrl, trustedProxies, logger, timeoutMs = 20_000 } = options;
  const app = Fastify({
    logger: false,
    genReqId: createRequestId,
    exposeHeadRoutes: false,
    bodyLimit: MAX_BODY_BYTES,
    trustProxy: trustedProxies.length > 0 ? [...trustedProxies] : false,
    frameworkErrors: (_err, request, reply) => void sendError(request, reply, "invalid_request"),
  });
  app.addHook("onSend", async (_request, reply) => {
    reply.header("cache-control", "no-store");
    reply.header("x-content-type-options", "nosniff");
  });
  app.addHook("onResponse", async (request, reply) => {
    const deviceId = request.headers[DEVICE_HEADERS.id];
    logger.info(
      {
        requestId: request.id,
        // The pattern, because the address can have the search words of the owner.
        route: `${request.method} ${request.routeOptions.url ?? "(unknown)"}`,
        status: reply.statusCode,
        durationMs: Math.round(reply.elapsedTime),
        ...(typeof deviceId === "string" && { deviceId: deviceId.slice(0, 36) }),
      },
      "Phone request",
    );
  });
  app.setErrorHandler((err: unknown, request, reply) => {
    const status = (err as { statusCode?: unknown }).statusCode;
    if (status === 429) return sendError(request, reply, "rate_limited");
    if (typeof status === "number" && status >= 400 && status < 500) {
      return sendError(request, reply, "invalid_request");
    }
    logger.error({ requestId: request.id, err }, "Phone request failed");
    return sendError(request, reply, "service_unavailable");
  });

  await app.register(rateLimit, { max: REQUESTS_PER_MINUTE, timeWindow: "1 minute" });
  // This limit also counts the requests to an unknown address.
  app.setNotFoundHandler({ preHandler: app.rateLimit() }, (request, reply) =>
    sendError(request, reply, "not_found"),
  );

  // The signature covers the exact bytes, so the BFF must not read and write the JSON again.
  app.removeAllContentTypeParsers();
  app.addContentTypeParser("application/json", { parseAs: "buffer" }, (_request, body, done) =>
    done(null, body),
  );

  const forward = async (request: FastifyRequest, reply: FastifyReply) => {
    const headers: Record<string, string> = {};
    for (const name of REQUEST_HEADERS) {
      const value = request.headers[name];
      if (typeof value === "string") headers[name] = value;
    }
    let response: Response;
    let body: Buffer;
    try {
      response = await fetch(`${apiUrl}${request.url}`, {
        method: request.method,
        headers,
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
        ...(Buffer.isBuffer(request.body) && { body: new Uint8Array(request.body) }),
      });
      body = Buffer.from(await response.arrayBuffer());
    } catch (err) {
      logger.warn({ requestId: request.id, err }, "The API does not answer");
      return sendError(request, reply, "service_unavailable");
    }
    for (const name of RESPONSE_HEADERS) {
      const value = response.headers.get(name);
      if (value !== null) reply.header(name, value);
    }
    return reply.code(response.status).send(body.length > 0 ? body : undefined);
  };

  for (const route of [...DEVICE_ROUTES, CONNECT_DEVICE_ROUTE]) {
    const [method, url] = route.split(" ") as ["GET" | "POST" | "PATCH", string];
    const isConnect = route === CONNECT_DEVICE_ROUTE;
    app.route({
      method,
      url,
      ...(url.includes(":id") && {
        schema: {
          params: { type: "object", properties: { id: { type: "string", pattern: UUID } } },
        },
      }),
      ...(isConnect && {
        config: { rateLimit: { max: CONNECTS_PER_MINUTE, timeWindow: "1 minute" } },
      }),
      onRequest: async (request, reply) => {
        const isSigned = Object.values(DEVICE_HEADERS).every((name) => request.headers[name]);
        if (!isConnect && !isSigned) return sendError(request, reply, "unauthenticated");
      },
      handler: forward,
    });
  }

  app.get("/healthz", async () => ({ status: "ok" }));
  return app;
}

# Logging, Metrics, and Redaction

All applications (`@inboxrove/api`, `@inboxrove/worker`) use the shared `pino` logger from `@inboxrove/core` (`createLogger`, `createRequestId`, `withRequestId`). Direct `console.*` calls are blocked by ESLint (`no-console: error`).

## Redaction rules

Every log call sanitizes both structured fields and message strings before output:

- **Keys redacted to `[REDACTED]`:** `password`, `appPassword`, `secret`, `token`, `accessToken`, `refreshToken`, `authorization`, `cookie`, `cursor`, `continuation`, `opaqueCursor`, `subject`, `address`, `email`, `from`, `to`, `cc`, `bcc`, `recipient`, `sender`, `rawHeaders`, `headers`, `snippet`, `text`, `body`, and `fullBody`.
- **String patterns redacted to `[REDACTED]`:** OAuth query parameters (`code`, `state`, `access_token`, `refresh_token`, `id_token`, `client_secret`), `Bearer <token>` headers, and email-address patterns.

## Metrics

`MetricsRegistry` accepts only bounded label keys (`role`, `connector`, `status`, `outcome`, `route`) and rejects any label value containing `@` or exceeding 64 characters.

`GET /metrics` gives the numbers in the Prometheus form, a common text form for monitoring programs. It needs no session, because it has no data of the owner.

| Name                                           | Meaning                                                                     |
| ---------------------------------------------- | --------------------------------------------------------------------------- |
| `inboxrove_worker_heartbeat_timestamp_seconds` | The time of the last sign of the worker, in seconds after 1970. 0 is never. |

## Health addresses

- `GET /healthz` tells that the API process runs.
- `GET /readyz` tells that the database answers, and that the worker gave a sign in the last 60 seconds. If not, the status is 503.

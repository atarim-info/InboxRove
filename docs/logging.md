# Logging, Metrics, and Redaction

All applications (`@inboxrove/api`, `@inboxrove/worker`) use the shared `pino` logger from `@inboxrove/core` (`createLogger`, `createRequestId`, `withRequestId`). Direct `console.*` calls are blocked by ESLint (`no-console: error`).

## Redaction rules

Every log call sanitizes both structured fields and message strings before output:

- **Keys redacted to `[REDACTED]`:** `password`, `appPassword`, `secret`, `token`, `accessToken`, `refreshToken`, `authorization`, `cookie`, `cursor`, `continuation`, `opaqueCursor`, `subject`, `address`, `email`, `from`, `to`, `cc`, `bcc`, `recipient`, `sender`, `rawHeaders`, `headers`, `snippet`, `body`, and `fullBody`.
- **String patterns redacted to `[REDACTED]`:** OAuth query parameters (`code`, `state`, `access_token`, `refresh_token`, `id_token`, `client_secret`), `Bearer <token>` headers, and email-address patterns.

## Metrics

`MetricsRegistry` accepts only bounded label keys (`role`, `connector`, `status`, `outcome`, `route`) and rejects any label value containing `@` or exceeding 64 characters.

# Owner login

InboxRove has one owner and no signup. The owner signs in with a password. The API then sets a session cookie.

## Set or change the password

1. Run `pnpm db:migrate`.
2. Run `pnpm owner:provision`.
3. Type the password two times. It must have at least 12 characters.

To use a script, send the password through standard input: `pnpm owner:provision < password-file`. The command does not accept the password as an argument, because other users of the computer can read arguments.

The command uses `MONGO_URI` (or `MONGO_URI_FILE`) and `MONGO_DB_NAME`. A password change ends all sessions.

## Contract for the login screen

| Request                 | Body                    | Success                                                      |
| ----------------------- | ----------------------- | ------------------------------------------------------------ |
| `POST /api/auth/login`  | `{ "password": "..." }` | `200` with `{ "ownerId", "expiresAt" }` and a session cookie |
| `GET /api/auth/session` | none                    | `200` with `{ "ownerId", "expiresAt" }`                      |
| `POST /api/auth/logout` | none                    | `204`, and the API clears the cookie                         |

The login screen calls `GET /api/auth/session` when it starts. A `401` means that it must show the password field.

Errors have this form: `{ "code", "message", "retryable", "requestId" }`.

| Status | Code                  | Meaning                                                                           |
| ------ | --------------------- | --------------------------------------------------------------------------------- |
| `400`  | `invalid_request`     | The body is not valid.                                                            |
| `401`  | `invalid_credentials` | The password is wrong, or no owner exists.                                        |
| `401`  | `unauthenticated`     | The session is missing, expired or signed out.                                    |
| `429`  | `rate_limited`        | More than 10 login attempts in one minute from one address. Wait, then try again. |

## Rules

- Every route needs a session, except `GET /healthz` and `POST /api/auth/login`. An unknown route also returns `401` without a session.
- A session ends after 7 days, at logout, after a password change or after a database restore.
- The cookie is `Secure`, `HttpOnly` and `SameSite=Lax`. Use HTTPS, or `http://localhost` in a browser that accepts `Secure` cookies there.
- The database holds a scrypt hash of the password and a keyed hash of the session token. It holds neither value itself.

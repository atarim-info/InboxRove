# Owner login

InboxRove has one owner and no signup. The owner signs in with a password. The API then sets a session cookie. A phone app does not use the password: see [devices.md](devices.md).

## Set or change the password

1. Run `pnpm db:migrate`.
2. Run `pnpm owner:provision`.
3. Type the password two times. It must have at least 12 characters.

To use a script, send the password through standard input: `pnpm owner:provision < password-file`. The command does not accept the password as an argument, because other users of the computer can read arguments.

The command uses `MONGO_URI` (or `MONGO_URI_FILE`) and `MONGO_DB_NAME`. A password change ends all sessions.

## Contract for the login screen

| Request                 | Body                    | Success                                                                   |
| ----------------------- | ----------------------- | ------------------------------------------------------------------------- |
| `POST /api/auth/login`  | `{ "password": "..." }` | `200` with `{ "ownerId", "expiresAt", "csrfToken" }` and a session cookie |
| `GET /api/auth/session` | none                    | `200` with `{ "ownerId", "expiresAt", "csrfToken" }`                      |
| `POST /api/auth/logout` | none                    | `204`, and the API clears the cookie                                      |

The login screen calls `GET /api/auth/session` when it starts. A `401` means that it must show the password field.

## Requests that change data

CSRF (cross-site request forgery) is an attack in which another site uses the owner's cookie. The API stops it with two checks on every request that is not a `GET`:

1. The `Origin` header must be in `ALLOWED_ORIGINS`. A browser adds this header itself.
2. The `X-CSRF-Token` header must contain the `csrfToken` of the current session.

`POST /api/auth/login` needs only the first check, because no session exists yet. The token stays the same for the whole session. Keep it in memory. After a page reload, get it again from `GET /api/auth/session`.

A script or `curl` must send both headers itself.

One `GET` changes data: `/api/accounts/oauth/gmail/callback`. The browser comes from Google and cannot send these headers. The signed `state` value takes their place. It is valid for one owner, one account, one sign-in and 10 minutes.

## Errors

[errors.md](errors.md) gives the form of an error and all codes. This table explains the codes for the login and the session.

| Status | Code                   | Meaning                                                                           |
| ------ | ---------------------- | --------------------------------------------------------------------------------- |
| `400`  | `invalid_request`      | The body is not valid.                                                            |
| `401`  | `invalid_credentials`  | The password is wrong, or no owner exists.                                        |
| `401`  | `unauthenticated`      | The session is missing, expired or signed out.                                    |
| `401`  | `invalid_pairing_code` | The code for a new phone is wrong, used or older than 5 minutes.                  |
| `403`  | `csrf_rejected`        | The origin or the CSRF token is wrong.                                            |
| `404`  | `not_found`            | The object is missing, or it belongs to another owner. The response is the same.  |
| `429`  | `rate_limited`         | More than 10 login attempts in one minute from one address. Wait, then try again. |

## Rules

- Every route needs a session, except `GET /healthz`, `GET /readyz`, `GET /metrics`, `POST /api/auth/login` and `POST /api/auth/devices`. An unknown route also returns `401` without a session.
- A session ends after 7 days, at logout, after a password change or after a database restore.
- The cookie is `Secure`, `HttpOnly` and `SameSite=Lax`. Use HTTPS, or `http://localhost` in a browser that accepts `Secure` cookies there.
- The database holds a scrypt hash of the password and a keyed hash of the session token. It holds neither value itself.
- Every response has `Cache-Control: no-store`, so that browsers and proxies do not keep private data.
- Every database query for owner data has an owner filter. `ownerCollection()` in `@inboxrove/db` adds it. `pnpm lint` rejects a direct query in `apps/`.

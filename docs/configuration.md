# Configuration

All API and worker settings are validated at startup by `@inboxrove/core` (`loadConfig` and `verifyStartup`). Reading `process.env` outside `packages/core/src/config/` is blocked by ESLint.

## Startup checks

`verifyStartup` fails closed with `StartupConfigError` if any of these fail:

- `CONFIG_VALIDATION_ERROR`: a required setting is missing or fails schema validation.
- `SECRET_FILE_ERROR`: a `*_FILE` path cannot be read or is empty.
- `KEY_FILE_ERROR`: `VAULT_KEY_FILE` is missing, unreadable, or shorter than 32 characters. The API also stops if the format is not valid.
- `SCHEMA_VERSION_MISMATCH`: the database schema version is missing or does not match `EXPECTED_SCHEMA_VERSION`.

## Settings

| Variable                        | Required | Default                                            | Description                                                                                                                                |
| ------------------------------- | -------- | -------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------ |
| `APP_ROLE`                      | No       | `api`                                              | Process role: `api` or `worker`.                                                                                                           |
| `NODE_ENV`                      | No       | `development`                                      | `development`, `test`, or `production`.                                                                                                    |
| `LOG_LEVEL`                     | No       | `info`                                             | `debug`, `info`, `warn`, or `error`.                                                                                                       |
| `HOST`                          | No       | `127.0.0.1`                                        | API bind address.                                                                                                                          |
| `PORT`                          | No       | `3000`                                             | API listen port (`1..65535`).                                                                                                              |
| `ALLOWED_ORIGINS`               | No       | `localhost` and `127.0.0.1` on `PORT`, with `http` | Web origins that may change data, with commas between them. Example: `https://mail.example.test`.                                          |
| `MONGO_URI`                     | Yes      | —                                                  | MongoDB replica-set connection string (supports `MONGO_URI_FILE`).                                                                         |
| `MONGO_DB_NAME`                 | No       | `inboxrove`                                        | MongoDB database name.                                                                                                                     |
| `EXPECTED_SCHEMA_VERSION`       | No       | `18`                                               | Expected migrated schema version.                                                                                                          |
| `VAULT_KEY_FILE`                | Yes      | —                                                  | Path to the credential key file. Create it with `pnpm vault:rotate`. See the [key runbook](runbook/keys.md).                               |
| `DELETION_LEDGER_FILE`          | No       | `secrets/deletion-ledger.json`                     | List of the disconnected accounts. The API writes it. The backup commands must use the same file.                                          |
| `SESSION_SECRET`                | Yes      | —                                                  | Key for the stored session hashes, min 32 chars. A new value ends all sessions (supports `SESSION_SECRET_FILE`).                           |
| `ACK_TOKEN_SECRET`              | Yes      | —                                                  | HMAC-SHA256 secret for acknowledgement tokens, min 32 chars (supports `ACK_TOKEN_SECRET_FILE`).                                            |
| `POLL_INTERVAL_SECONDS`         | No       | `300`                                              | Worker polling interval in seconds (`>= 60`).                                                                                              |
| `IMAP_ALLOWED_HOSTS`            | No       | —                                                  | Mail servers in addition to Gmail, AOL and mail.com, with commas between them. No ports.                                                   |
| `IMAP_ALLOWED_PRIVATE_NETWORKS` | No       | —                                                  | Private networks that may have a mail server, for example `192.168.5.0/24`.                                                                |
| `WORKER_CONCURRENCY`            | No       | `4`                                                | Max concurrent account sync jobs (`1..16`).                                                                                                |
| `NTFY_URL`                      | No       | —                                                  | Address of the `ntfy` server. Without it, InboxRove sends no alerts. See [Alerts](alerts.md).                                              |
| `NTFY_TOPIC`                    | No       | —                                                  | Topic name on that server. Necessary together with `NTFY_URL`.                                                                             |
| `NEW_MAIL_ALERTS`               | No       | `on`                                               | `off` stops the alerts for new mail.                                                                                                       |
| `STOPPED_ALERT_HOURS`           | No       | `2`                                                | Send an alert when an account has no complete check for this number of hours. `0` turns the alert off.                                     |
| `STOPPED_ALERT_QUIET_HOURS`     | No       | `6`                                                | After this alert, send no second one for the same account before this number of hours.                                                     |
| `NTFY_ALLOWED_PRIVATE_NETWORKS` | No       | (empty)                                            | Private networks where the `ntfy` server may be, for example `192.168.5.0/24`.                                                             |
| `NTFY_TOKEN`                    | No       | —                                                  | Optional `ntfy` bearer token (supports `NTFY_TOKEN_FILE`).                                                                                 |
| `GMAIL_OAUTH_CLIENT_ID`         | No       | —                                                  | Client ID for the Google sign-in. See the [guide](runbook/google-sign-in.md). Set all three values, or none.                               |
| `GMAIL_OAUTH_CLIENT_SECRET`     | No       | —                                                  | Client secret for the Google sign-in (supports `GMAIL_OAUTH_CLIENT_SECRET_FILE`).                                                          |
| `GMAIL_OAUTH_REDIRECT_URI`      | No       | —                                                  | Address that Google sends the browser to. It ends with `/api/accounts/oauth/gmail/callback`.                                               |
| `PHONE_URL`                     | No       | —                                                  | The public address of the BFF, for example `https://phone.example.test`. The QR code for a phone has it. Without it, no phone can connect. |

## Permitted mail servers

InboxRove connects only to the servers of the [presets](providers.md) and to the hosts in `IMAP_ALLOWED_HOSTS`. A name is not enough: InboxRove also checks each address of the name, and it connects only to a checked address.

- **Always blocked:** this computer (`127.0.0.0/8`, `::1`), link-local addresses (`169.254.0.0/16`, `fe80::/10`), the metadata addresses of cloud servers, and all other addresses that are not public.
- **Blocked by default:** private networks. If your mail server is in one, add its host to `IMAP_ALLOWED_HOSTS` and its network to `IMAP_ALLOWED_PRIVATE_NETWORKS`. The network must be inside `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `100.64.0.0/10` or `fc00::/7`.
- **Certificate:** always checked. A self-signed certificate is refused.

The API and the worker must have the same values. The API refuses a new account on another server.

## Settings of the BFF

`apps/mobile-bff` reads only these settings. It needs none of the secrets above.

| Setting               | Required | Default     | Meaning                                                                                                                                      |
| --------------------- | -------- | ----------- | -------------------------------------------------------------------------------------------------------------------------------------------- |
| `BFF_API_URL`         | Yes      | None        | The address of the API in the private network, without a path. Example: `http://api:3000`.                                                   |
| `BFF_HOST`            | No       | `127.0.0.1` | The address on which the BFF listens.                                                                                                        |
| `BFF_PORT`            | No       | `3001`      | The port of the BFF.                                                                                                                         |
| `BFF_TRUSTED_PROXIES` | No       | Empty       | The networks of the proxies before the BFF, with commas between them. Only they can tell the address of the phone. Example: `172.18.0.0/16`. |
| `LOG_LEVEL`           | No       | `info`      | `debug`, `info`, `warn` or `error`.                                                                                                          |

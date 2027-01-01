# API errors

Every error response has the same JSON form:

```json
{
  "code": "not_found",
  "message": "Not found.",
  "retryable": false,
  "requestId": "0b6f3c1e-7f0a-4c55-9d0e-2f4b8f1f7a10"
}
```

- `code` is stable. Use it in a client.
- `message` is a safe text for the owner. It can change.
- `retryable` tells if the same request can work later without a change.
- `requestId` finds the request in the server log.

An error never contains a stack trace, a database error or the text of a mail provider. Those details go only to the server log.

## Codes

| Status | Code                    | Retry | Meaning                                                                                                                 |
| ------ | ----------------------- | ----- | ----------------------------------------------------------------------------------------------------------------------- |
| `400`  | `invalid_request`       | No    | The address, a header or the body is not valid.                                                                         |
| `400`  | `host_not_allowed`      | No    | The mail server is not on the permitted list. See [Permitted mail servers](../configuration.md#permitted-mail-servers). |
| `400`  | `google_not_configured` | No    | The settings for the Google sign-in are missing. See the [guide](../runbook/google-sign-in.md).                         |
| `400`  | `phone_not_configured`  | No    | The setting `PHONE_URL` is missing. See the [guide](devices.md).                                                        |
| `401`  | `unauthenticated`       | No    | The session is missing, expired or signed out.                                                                          |
| `401`  | `invalid_credentials`   | No    | The password is wrong, or no owner exists.                                                                              |
| `401`  | `invalid_pairing_code`  | No    | The code for a new phone is wrong, used or older than 5 minutes.                                                        |
| `403`  | `csrf_rejected`         | No    | The origin or the CSRF token is wrong.                                                                                  |
| `404`  | `not_found`             | No    | The object is missing, or it belongs to another owner. The response is the same.                                        |
| `409`  | `stale_generation`      | No    | The account changed after the client loaded it. Load it again.                                                          |
| `429`  | `rate_limited`          | Yes   | Too many requests. Wait for the number of seconds in the `Retry-After` header.                                          |
| `500`  | `internal_error`        | No    | An error in InboxRove. Look for the `requestId` in the server log.                                                      |
| `503`  | `worker_inactive`       | Yes   | The worker gave no sign for 60 seconds. Start it with `pnpm start:worker`.                                              |
| `503`  | `service_unavailable`   | Yes   | The API cannot reach the database. Try again later.                                                                     |

## Add an error

1. Add the code to `API_ERRORS` in `apps/api/src/errors.ts`.
2. Add a row to the table above. A test compares the two lists.
3. Throw `new ApiError("<code>")` in the route.

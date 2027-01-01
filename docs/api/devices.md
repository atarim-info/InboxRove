# Phone app

A phone app has its own key. It does not use the password of the owner, and it has no cookie.

## Connect a phone

1. The owner opens the page "Phones" in a browser and asks for a code (`POST /api/auth/pairing-codes`).
2. The web page shows a QR code. Its text is JSON: `{"v":1,"url":"<address of the BFF>","code":"<code>"}`. The code works one time, for 5 minutes.
3. The phone scans the code.
4. The phone makes a key pair in its protected key storage: ECDSA with the curve P-256. The secret key must not leave this storage.
5. The phone sends the code, a name and the public key (`POST /api/auth/devices`). The answer has the ID of the phone.

The setting `PHONE_URL` has the address of the BFF. Without it, the web page makes no code.

## Sign a request

The phone sends these headers with each request:

| Header               | Value                                                                                |
| -------------------- | ------------------------------------------------------------------------------------ |
| `X-Device-Id`        | The ID of the phone.                                                                 |
| `X-Device-Time`      | The time in milliseconds since 1970. A difference of more than 2 minutes is refused. |
| `X-Device-Nonce`     | 22 to 64 random characters. The API accepts each value one time.                     |
| `X-Device-Body-Hash` | SHA-256 of the body in base64url. An empty body also has a hash.                     |
| `X-Device-Signature` | The signature (ECDSA with SHA-256, DER form) in base64url.                           |

The phone signs these lines, with a line feed between them:

```text
inboxrove-device-v1
<method, for example GET>
<path and query, exactly as sent>
<X-Device-Id>
<X-Device-Time>
<X-Device-Nonce>
<X-Device-Body-Hash>
```

`deviceSigningText` in `@inboxrove/core` makes this text. If the clock of the phone is wrong, the phone can use the `Date` header of an answer to correct it.

## What a phone can do

A phone can use only these routes. Each other route gives a 404, also with a correct signature:

- `GET /api/accounts`
- `POST /api/accounts/:id/refresh`
- `POST /api/accounts/:id/acknowledgements`
- `GET /api/messages`
- `GET /api/messages/:id`
- `PATCH /api/messages/:id`
- `POST /api/messages/:id/text`
- `GET /api/messages/:id/text`
- `POST /api/auth/logout`, which deletes this phone

So a phone cannot add, change or delete an account. It cannot connect or block another phone.

## Block a phone

The access of a phone ends:

- when the owner selects "Block" on the page "Phones" (`DELETE /api/auth/devices/:id`)
- when the phone signs out
- after 90 days without a request
- after a change of the owner password
- after a database restore

The next request of the phone then gets a 401. The database holds only the public key, so a leaked backup does not give access.

## The BFF

BFF means "backend for frontend". It is a small server (`apps/mobile-bff`) that only the phone app uses. If InboxRove is reachable from the internet, open only the BFF. Keep the web page and the API in a private network.

```text
Phone -> HTTPS proxy, such as Traefik -> BFF -> API
```

- It sends only the routes of this page to the API. It answers each other address itself, with a 404.
- It sends only the headers of the phone. A cookie never goes through.
- It sends the exact bytes of the body, because the signature covers them. The limit is 16 KB.
- It permits 240 requests in one minute from one address, and 5 attempts to connect a phone.
- It has no secret, no key and no database. The API checks each signature, so a break-in in the BFF does not give access to the mail.
- Its log has the route, the status and the ID of the phone. It has no search words, no address of a message and no signature.

The BFF has no HTTPS of its own, so it needs a proxy before it. Set `BFF_TRUSTED_PROXIES` to the network of this proxy. Without it, all phones share one limit. See [configuration.md](../configuration.md#settings-of-the-bff).

To start it in the pilot installation: `docker compose --profile mobile up -d`.

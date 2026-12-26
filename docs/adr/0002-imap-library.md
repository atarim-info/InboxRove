# ADR 0002: IMAP library

- **Status:** Accepted
- **Date:** 2026-12-25
- **Task:** T3.0

## Context

The IMAP connector reads mail headers. It must never change a mailbox. The list of permitted commands is in [AGENTS.md](../../AGENTS.md#read-only-imap-commands). So the library must let InboxRove check each command before the network gets it.

## Decision

Use `imapflow@2.15.2` (MIT), pinned to this exact version.

`node-imap` (npm name `imap`) and `emailjs-imap-client` can also read headers without a change to the mailbox. But they had no release for more than six years, and `npm audit` reports high-severity problems in both.

## Comparison

Checked on 2026-12-25, in the npm registry, in the source code of each package, and with `npm audit`.

| Item                       | `imapflow@2.15.2`                                | `imap@0.8.19`                                 | `emailjs-imap-client@3.1.0`                          |
| -------------------------- | ------------------------------------------------ | --------------------------------------------- | ---------------------------------------------------- |
| License                    | MIT                                              | MIT                                           | MIT                                                  |
| Last release               | 2026-12-23                                       | 2016-12-06                                    | 2020-02-14                                           |
| `npm audit`                | No known problems                                | High: `semver`, through `utf7`                | High: `node-forge`, through `emailjs-tcp-socket`     |
| TypeScript types           | Included                                         | Not included                                  | Not included                                         |
| TLS settings               | `secure` and all Node.js TLS options             | `tls` and all Node.js TLS options             | None on Node.js. It uses the defaults                |
| `EXAMINE`                  | `mailboxOpen(path, { readOnly: true })`          | `openBox(path, true)`                         | `selectMailbox(path, { readOnly: true })`            |
| `SELECT` without a request | Not found in the read path                       | Not found in the read path                    | Yes: a fetch from a folder that is not open sends it |
| `BODY.PEEK` header fetch   | Always. It has no option to fetch without `PEEK` | Default. `markSeen: true` removes `PEEK`      | The caller writes the item name                      |
| `UIDVALIDITY`              | `mailbox.uidValidity` (`bigint`)                 | `box.uidvalidity`                             | In the `selectMailbox` result                        |
| Place to check a command   | `send()`: name and arguments as data             | `_enqueue()`: one text line                   | `enqueueCommand()`: name and arguments as data       |
| Command log                | `logger`, `logRaw`. Passwords are masked         | `debug` function. The password is in the text | `logger`                                             |
| Timeouts                   | Connection, greeting, socket, lock               | Connection, login, socket                     | Connection, socket                                   |
| `IDLE`                     | Yes. The automatic start can be off              | Yes. The automatic start can be off           | Yes                                                  |

## How to intercept every command

T3.2 makes a subclass of `ImapFlow` and overrides `send()`. The proof in [`packages/connector-imap/spike`](../../packages/connector-imap/spike/guarded-client.ts) does this.

1. ImapFlow puts each tagged command in a queue. It sends each one through `send({ tag, command, attributes })`.
2. The override checks `command` and `attributes` against the permitted list.
3. If the command is not permitted, the override throws. ImapFlow then rejects that command, and the network gets no byte of it.
4. If the command is permitted, the override adds its name to the trace. It then calls the `send()` method of the library.

Two kinds of line do not go through `send()`: the login data after `AUTHENTICATE`, and `DONE` after `IDLE`. Each belongs to a command that `send()` already checked. Both go through the library's `write()` method.

The integration test puts a recording proxy (a relay that keeps a copy of the bytes) between the client and the test server. It compares the trace with the recorded bytes.

## Consequences

Rules for the product guard:

- **`send()` is an internal method.** The public types do not have it, and a new version can change it. Keep the exact version pin. Stop at startup if the method is missing. Keep the proxy test for each upgrade.
- **A refusal can be silent.** Some ImapFlow functions catch the error. For example, `messageFlagsAdd()` returns `false`. The guard must record each refusal itself, and should close the connection.
- **Check the fetch items too.** The command name `UID FETCH` is not sufficient.

Commands that ImapFlow sends without a request, and that are not permitted:

| Command              | When                                               | How to prevent it                                             |
| -------------------- | -------------------------------------------------- | ------------------------------------------------------------- |
| `COMPRESS`           | After login, if the server has it                  | `disableCompression: true`                                    |
| `STARTTLS`           | If the connection has no TLS and the server has it | `secure: true`, or `doSTARTTLS: false` for the test server    |
| `LIST "" <folder>`   | Before the first `EXAMINE` of a folder             | Put the folder in the internal `folders` map first            |
| `LIST "" ""`         | After login, if the server has no `NAMESPACE`      | The guard refuses it. The session continues without a problem |
| `EMAILID` in a fetch | If the server has `OBJECTID`                       | Delete `OBJECTID` from `client.capabilities` after login      |

Other settings:

- Set `disableAutoIdle: true`, because `IDLE` comes in a later phase.
- Set `clientInfo`. With the default, `ID` tells the server the library name and the operating system version. An empty value removes a field. Do this for `version`, `vendor`, `support-url` and `os`.
- Set `logger`. The default logger writes the mailbox user name to the log.
- Keep the default certificate check. ImapFlow refused a self-signed certificate and a wrong host name before it sent a command.

License note: `@zone-eu/mailsplit@5.4.33` is a dependency of ImapFlow. Its license is `MIT OR EUPL-1.1+`. InboxRove takes MIT. `.github/license-allowlist.json` records this choice.

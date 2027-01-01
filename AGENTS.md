# InboxRove workspace instructions

This file holds the rules for every coding agent and every person who changes this repository. Tool-specific files, such as `CLAUDE.md`, only point here.

The task plan, PRD (product requirements) and DLD (detailed design) are in the owner's private Documentation repository, under `InboxRove/`. If you cannot read them, ask the owner for the task text. This repository is public, so do not copy private planning text into it. If the plan disagrees with the PRD or DLD, the PRD and DLD win. Report the conflict in the pull request.

## Commands

Use Node.js from `.nvmrc` and `pnpm` from `packageManager` in `package.json`. Integration tests need Docker.

| Purpose                                | Command                          |
| -------------------------------------- | -------------------------------- |
| Install dependencies                   | `pnpm install --frozen-lockfile` |
| Build (run this before all tests)      | `pnpm build`                     |
| Unit tests                             | `pnpm test`                      |
| Lint                                   | `pnpm lint`                      |
| Format check                           | `pnpm format:check`              |
| Type check                             | `pnpm typecheck`                 |
| License check                          | `pnpm license:check`             |
| Start local MongoDB and test IMAP      | `pnpm dev:up`                    |
| Add fake test mailboxes                | `pnpm dev:seed`                  |
| Integration tests                      | `pnpm test:integration`          |
| Fault tests of the sync only           | `pnpm test:faults`               |
| Browser tests of the web page and app  | `pnpm test:e2e`                  |
| Install test of the pilot              | `pnpm test:pilot`                |
| Create the owner, or change password   | `pnpm owner:provision`           |
| Create or change the credential key    | `pnpm vault:rotate`              |
| Check a real mailbox (owner only)      | `pnpm verify:live`               |
| Show how fast new mail appears         | `pnpm report:freshness`          |
| Start the API                          | `pnpm start:api`                 |
| Start the worker                       | `pnpm start:worker`              |
| Back up the database                   | `pnpm ops:backup`                |
| Restore the database                   | `pnpm ops:restore`               |
| Remove local services and their data   | `pnpm dev:down`                  |

Run `pnpm dev:up` and `pnpm dev:seed` before the integration tests.

## Before you start

1. Read the plan section for your task, and every document that it links.
2. Check that every task in "Depends on" is merged to `main`. If one is not merged, stop and report it.
3. Create one branch for the task: `task/<task-id>-<short-name>`, for example `task/T3.2-command-guard`. If your tool requires a different branch name, put the task ID in the pull request title.

## While you work

- Do one task per pull request. Do not add work from other tasks.
- Write the tests first, or with the code. Each acceptance item needs at least one automated test, unless the task says "manual".
- Use only fake or generated credentials. Never put a real mailbox address, password, app password, token or message in code, fixtures, logs or pull request text.
- Never send a mailbox-changing command to any server. See [Read-only IMAP commands](#read-only-imap-commands).
- Never widen a provider scope, add a provider write capability, or add an external network call that the task does not name.
- Never disable, skip or weaken a test to make CI pass. Never use `--no-verify`.
- Pin every new dependency to an exact version. Record its license in the pull request. Apache-2.0, MIT, BSD and ISC are approved. Ask before you add any other license.
- Follow the existing code style. Run `pnpm lint`, `pnpm format:check`, `pnpm typecheck`, `pnpm test` and `pnpm license:check` before you push.

## When to stop and ask

Write the question in the pull request or task. Do not guess when:

- the task needs a real credential, a real account or owner input;
- the PRD, DLD and plan disagree;
- the task depends on a decision that is still open;
- you cannot meet the definition of done without a scope change;
- a test shows a provider write, a data leak or a cross-owner access.

## Read-only IMAP commands

InboxRove only reads mail. The IMAP connector may send only these commands:

- `CAPABILITY`, `ID`, `LOGIN`, `AUTHENTICATE`, `ENABLE`, `NAMESPACE`
- `EXAMINE`, `STATUS`, `UID SEARCH`, `NOOP`, `LOGOUT`
- `CLOSE`, only after `EXAMINE`
- `IDLE` and `DONE`, in a later phase
- `UID FETCH`, only with these items:
  - `BODY.PEEK[HEADER.FIELDS (...)]`
  - `BODY.PEEK[TEXT]<0.2048>` or `BODY.PEEK[1]<0.2048>`, for the plain-text snippet
  - `BODY.PEEK[TEXT]<0.32768>`, for the snippet of a message whose first 2,048 bytes show no words
  - `BODY.PEEK[TEXT]<0.524288>`, for the full text of one message, only when the owner opens this message
  - `FLAGS`, `INTERNALDATE`, `RFC822.SIZE`, `UID`, `ENVELOPE`, `X-GM-MSGID`

The owner approved the full text on 2026-12-29. Show it as plain text only, but web addresses can be links (approved on 2026-12-29). Load nothing from a link before the owner clicks it. Delete the copy after one hour. Never put it in a log or a backup.

These are forbidden:

- `SELECT`, `STORE`, `COPY`, `MOVE`, `APPEND`, `EXPUNGE`, `UID EXPUNGE`
- `DELETE`, `CREATE`, `RENAME`, `SUBSCRIBE`, `UNSUBSCRIBE`
- any `FETCH` of `BODY[` without `.PEEK`, and any `FETCH` of `RFC822` or `RFC822.TEXT`
- any SMTP connection from the application. Test code may send fake mail to the local test server only.

A command that is on neither list is also forbidden. Ask before you add one.

## Read-only Gmail API calls

The Gmail connector also only reads mail. It uses the `gmail.readonly` scope. The narrower scope `gmail.metadata` gave no snippets for a real account (task E0), so the owner approved `gmail.readonly` on 2026-12-28. This scope can read full messages. So the rules for `format` below are important.

The connector may call only these Gmail API methods:

- `users.getProfile`
- `users.messages.list`
- `users.messages.get`, with `format=metadata`
- `users.messages.get`, with `format=full`, only when the owner opens this message (approved on 2026-12-29)
- `users.history.list`
- `users.labels.list` and `users.labels.get`

OAuth calls to get, refresh and revoke the connector's own tokens are also allowed.

These are forbidden:

- the `gmail.send`, `gmail.compose`, `gmail.insert`, `gmail.modify`, `gmail.labels`, `gmail.settings.basic`, `gmail.settings.sharing` and `https://mail.google.com/` scopes
- `users.messages.send`, `modify`, `batchModify`, `trash`, `untrash`, `delete`, `batchDelete`, `insert` and `import`
- the same kind of write on `users.threads`, `users.drafts`, `users.labels` and `users.settings`
- `users.watch` and `users.stop`

A method that is on neither list is also forbidden. Ask before you add one.

## Pull requests

Use the template in `.github/pull_request_template.md`. Complete every section.

A different agent or a person reviews each pull request. Prefer a reviewer from a different vendor than the author.

A task is done only when every item in the template's "Definition of done" is true, together with the items that the task adds.

## Required style for outcome results

Apply this style to every final answer, review, plan, report, and status summary in this workspace. Target about **80% ASD-STE100 Simplified Technical English**.

- Use short sentences. Keep each sentence under about 20 words.
- Use active voice.
- Put one idea in each sentence.
- Use simple, common words.
- Explain a technical term the first time you use it.
- Give steps in order. Put one action in each step.
- Keep the numbers, evidence, file paths, and links from the analysis. Remove decoration.

Example of the required form: "The connector reads headers only. It never sends mail. Step 2 records the setup time."

Reason: requested by the workspace owner on 2026-11-15.

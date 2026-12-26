# Check a real mailbox

`pnpm verify:live` shows that InboxRove does not change a real mailbox. Only the owner runs it, because it needs a real password.

## What it does

1. It reads the flags of all Inbox messages, and the counts of the usual folders. This is the first snapshot.
2. It uses InboxRove as the owner does: connect, first sync, second sync, message details, disconnect.
3. It makes a second snapshot and compares the two.
4. It checks each IMAP command that it sent against the permitted list.

It uses its own database, `inboxrove_live_check`. It removes this database at the end.

## Steps

1. Use a test account. Send at least one message to it.
2. Close the other mail programs of this account. A message that you open there changes a flag, and the check fails.
3. Start the local database with `pnpm dev:up`.
4. Run the check for the provider: `pnpm verify:live gmail`, `pnpm verify:live aol` or `pnpm verify:live mailcom`.
5. Type the mail address and the app password. The command does not show or save the password.
6. Read the last lines. `PASSED` means zero changes.

If new mail comes during the check, the result is `FAILED`. Run the check again.

If you stop the check with Ctrl+C, its database stays. The next run removes it. Without a next run, `pnpm dev:down` also removes it, together with all local test data.

## Report

The report is in `live-check-reports/`. Git ignores this folder. The report has the provider, the steps, the counts and the commands. It has no address, no password and no text of a message.

The check knows only the usual folder names, because the read-only list does not permit the command that lists folders. The report shows the folders that it found.

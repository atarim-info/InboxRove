# How the sync works

The worker syncs each account by itself. One pass reads the changes of one mailbox and publishes them.

## One pass

1. The scheduler finds an account that is due. It takes a lease: the right to sync the account for 120 seconds. It renews the lease every 30 seconds.
2. The connector reads the mailbox in pages. Each page goes into staging, together with the position after it.
3. When the last page is there, one transaction publishes all pages. Until then, the owner sees the old messages.
4. The scheduler sets the next start: 5 minutes later, with a random difference of up to 10 percent.

If the worker stops in the middle, the next worker continues with the stored position.

The first pass is a baseline. It reads the messages of the last 30 days, 1,000 at most. It is silent: none of its messages count as new. InboxRove also starts a baseline when the server does not accept the old position any more, for example after a new UIDVALIDITY number.

## The short preview of an IMAP message

1. The worker reads the first 2 KB of the text of each new message.
2. If these bytes show no words, it reads up to 32 KB of this message. Many designed messages start with a long block of style data.
3. It stores 200 characters at most, and drops the other bytes. The message stays unread at the provider.

Some servers do not send the separator of the message parts in the header fields. Then the worker finds the separator in the text.

Some messages stay without a preview, for example a message with only a picture. The log then has the number of bytes and the types of the parts, but no mail text.

## Important messages

You can mark a message with a star. The star is only in InboxRove.

- InboxRove sends nothing to the provider. Gmail and other mail programs do not show the star.
- A check for new mail does not change the star. It also stays when an account changes to the Google sign-in, if the message has a Message-ID.
- A star does not keep a message longer. When a message leaves the 30 days or the 1,000 messages, its star goes too. The message stays at the provider.
- A backup includes the stars.

## The full text of a message

The sync reads only the start of each text. When you open a message, InboxRove reads its full text:

1. The web page asks the API for the text, after the message is open for 0.4 seconds.
2. The API stores the request. It does not connect to the provider itself.
3. The worker looks for requests each second. It reads this one message from the provider.
4. The web page shows the text as plain text.

These rules apply:

- The message stays unread at the provider.
- InboxRove deletes its copy one hour after it read the text. MongoDB does this about once each minute, and the API does not give an older text. A backup and the log do not have the text.
- InboxRove reads no attachments and no pictures. It changes HTML to plain text.
- Links with `http` and `https` are clickable, and they open in a new tab. InboxRove loads nothing before you click. The real website is beside the text of a link. If the text names another website, you see a warning.
- A newsletter can use a link that tells the sender about your click. InboxRove cannot prevent this.
- With IMAP, it reads the first 512 KiB of the message. It shows 200,000 characters at most. The page tells you when the end is missing.
- It does not read a text from an account that is paused, that needs a new sign-in, or that the provider asked to wait.
- A failure does not change the health of the account. Select "Try again" to ask again.

## Health of an account

```mermaid
stateDiagram-v2
    [*] --> syncing: account added
    syncing --> healthy: complete pass
    syncing --> failed: failure
    healthy --> healthy: complete pass
    healthy --> failed: failure
    failed --> failed: failure, longer wait
    failed --> healthy: complete pass
    failed --> reauthorization_required: sign-in refused
    healthy --> reauthorization_required: sign-in refused
    syncing --> reauthorization_required: sign-in refused
    reauthorization_required --> syncing: owner gives a new password
```

`syncing`, `healthy` and `failed` are the health status. `reauthorization_required` is a lifecycle state. In that state, the health status is `failed` with the code `auth_failed`, and InboxRove does not try again by itself.

| Code           | Meaning                                              |
| -------------- | ---------------------------------------------------- |
| `auth_failed`  | The provider refused the user name or the password.  |
| `tls_failed`   | The encrypted connection is not possible.            |
| `dns_failed`   | The name of the mail server has no address.          |
| `timeout`      | The server did not answer in 30 seconds.             |
| `rate_limited` | The provider asks InboxRove to come back later.      |
| `unavailable`  | The server has a problem, or InboxRove has a defect. |
| `unsupported`  | InboxRove cannot or must not connect to this server. |

The messages stay in the list during a failure. The API marks them as stale: they can be too old. It also marks them as stale when the last complete pass is more than 15 minutes ago.

## Waiting after a failure

The time before the next try doubles after each failure in a row. A random part of it spreads the accounts.

| Failure in a row | Wait             |
| ---------------- | ---------------- |
| 1                | 30 to 60 seconds |
| 2                | 1 to 2 minutes   |
| 3                | 2 to 4 minutes   |
| 4                | 4 to 8 minutes   |
| 5                | 8 to 16 minutes  |
| 6 or more        | 15 to 30 minutes |

If the provider asks for a longer time, InboxRove waits that long, but 24 hours at most. A complete pass sets the counter to zero. Each account has its own counter, so a failure does not delay other accounts.

## Pause, resume and disconnect

Each account has a generation number. Pause, resume, a new password, a new Google sign-in and disconnect increase it. A job works only for the generation that it started with, so a running job cannot publish after one of these steps.

- **Pause** stops the sync. The messages stay in the list, and the API marks them as stale after 15 minutes.
- **Resume** continues at the last published position. Mail that arrived during the pause counts as new.
- **New password** stores the password and starts the sync at the last published position. The messages stay.
- **Edit user name or password** replaces "New password" before the first complete pass. The owner can correct the user name and keep the stored password. After this pass, the user name cannot change, because another user name can be another mailbox.
- **Change to the Google sign-in** is possible for an IMAP account of Google. It deletes the app password and the position, because the Gmail API has other message keys. The next pass is a silent baseline, and the old messages stay until it is complete.
- **Disconnect** deletes the account from InboxRove. It changes nothing at the mail provider.

A disconnect has these steps:

1. Mark the account as `deleting`, end its lease and delete its password, all in one transaction.
2. Add the account to the deletion ledger. See the [backup runbook](runbook/backup-restore.md).
3. Delete the messages, the receipts, the staging data and the position.
4. Delete the account.

If a step fails, the account stays in the state `deleting`. A second disconnect continues. The API also does this for all such accounts when it starts.

## Fault tests

`pnpm test:faults` runs the sync with random faults: crashes, lost leases, provider failures, mailbox changes and owner actions. It uses 25 accounts and 200 random schedules. It needs the local MongoDB.

A seed is the start number of a schedule. The same seed always gives the same schedule. If a run fails, the test prints the seed and its last actions. To run only that schedule again:

```sh
FAULT_SEED=17 pnpm test:faults
```

`FAULT_RUNS` changes the number of schedules.

## The worker

`pnpm start:worker` starts the worker. It looks for due accounts every 5 seconds, and syncs `WORKER_CONCURRENCY` accounts at the same time. It also writes a heartbeat to the database every 15 seconds.

`POST /api/accounts/{id}/refresh` makes an account due now. Many requests give one pass. When the provider asked InboxRove to come back later, the request does not change the due time.

## New messages

Each publication has a number, the account sequence. A message is new when it came after the sequence that the owner acknowledged.

- `GET /api/messages` gives a signed publication token for each account. The token has the sequence that the owner sees.
- `POST /api/accounts/{id}/acknowledgements` with this token acknowledges all messages of the account up to this sequence, not only the messages on the page.
- The acknowledged sequence never goes down. A token from an old browser tab changes nothing.
- An acknowledgement does not change a message at the mail provider.

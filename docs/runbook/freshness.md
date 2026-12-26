# Measure How Fast New Mail Appears

The target: at least 95% of the new messages appear in InboxRove in 7 minutes. This is only for the time when the checks work. `pnpm report:freshness` measures it.

## What InboxRove records

For each message, InboxRove keeps three values. It keeps them also when the message leaves the Inbox, until you disconnect the account.

- The time when the mail provider received the message.
- The time when the message appeared in InboxRove.
- The problem of the account, if the check before this one failed. For example, `rate_limited` means that the provider asked InboxRove to wait.

## Steps

1. Let InboxRove run without a stop for the full period, for example 24 hours.
2. Run `pnpm report:freshness 24`. The number is the number of hours. In the [pilot installation](pilot.md), run `docker compose run --rm tools /app/scripts/report-freshness.mjs 24`.
3. Read the line `Checks worked`. The target is for this line.
4. Read the lines under `After failed checks`. They show throttling and outages, and they are not in the first result.

Example:

```text
Checks worked: 118 of 120 on time (98.3%), median 2.6 min, 95% in 5.2 min, longest 9.0 min
  imap.example.test: 118 of 120 on time (98.3%), median 2.6 min, 95% in 5.2 min, longest 9.0 min

After failed checks (not in the result above):
  rate_limited: 0 of 3 on time (0.0%), median 14.0 min, 95% in 16.0 min, longest 16.0 min
```

## What the numbers do not show

- Messages of the first sync of an account do not count.
- Messages that the provider gave no usable time do not count.
- The last 7 minutes are not in the period. A late message from these minutes is possibly not found yet.
- If InboxRove or the computer did not run, or an account was paused, the messages from that time count as late.
- `unavailable` can also mean an error in InboxRove. Look for `Sync failed because of an internal error` in the log of the worker.
- If you move an old message into the Inbox, it can count as late.

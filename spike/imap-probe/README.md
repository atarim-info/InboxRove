# IMAP probe (spike S1)

This probe answers three questions for one account:

1. Does the provider accept TLS and an app password?
2. How long does one bounded metadata pass take?
3. How long does a flag-only pass take?

An app password is a long random password that works for one app only.

The probe is read-only. It selects INBOX with EXAMINE, which is a read-only select. It fetches headers with BODY.PEEK, which does not set the \Seen flag. It never sends STORE, COPY, MOVE, APPEND, EXPUNGE or DELETE.

The probe needs Python 3.9 or newer. It uses the standard library only. You do not install anything.

## Step 1. Prepare one test account per provider

Do this for one Gmail account, one AOL account and one mail.com account.

Use a test account, not your main account, if you can.

### Gmail

1. Open `myaccount.google.com/security`.
2. Turn on 2-Step Verification.
3. Open `myaccount.google.com/apppasswords`.
4. Create one app password. Name it `InboxRove spike`.
5. Copy the 16-character password.
6. Open Gmail settings.
7. Open the `Forwarding and POP/IMAP` tab.
8. Set `IMAP access` to `Enable IMAP`.
9. Save the change.

For a Google Workspace account, confirm that the admin console allows IMAP and app passwords. You are the admin.

### AOL

1. Open your AOL account security page.
2. Create an app password.
3. Copy the password.

### mail.com

1. Turn on two-factor authentication.
2. Open the security options.
3. Create an application-specific password.
4. Copy the password.
5. Open the mail.com settings.
6. Turn on POP3 and IMAP. mail.com turns them off by default.

## Step 2. Create the local secrets file

1. Copy `.env.example` to `.env`. Do both files stay in this folder.
2. Put the provider in `IMAP_PROVIDER`. Use `gmail`, `aol` or `mailcom`.
3. Put the address in `IMAP_USER`.
4. Put the app password in `IMAP_PASSWORD`.

Do not commit `.env`. The root `.gitignore` already ignores it.

## Step 3. Run the probe

Run one provider at a time.

```powershell
python spike/imap-probe/probe.py --out spike/imap-probe/report-gmail.txt
```

Replace `gmail` with `aol` or `mailcom` for the other two runs.

The script prints a report. It also writes a `.txt` file and a `.json` file.

## Step 4. Check the result

Check these values in the report:

| Value | What it tells us |
|---|---|
| `login` | `accepted` means the provider takes the app password. |
| `tls_verified` | `True` means the server certificate is valid. |
| `inbox_message_count` | The size of the mailbox. |
| `uidvalidity` | The mailbox generation. A change means a full rescan. |
| `pass1_fetch_headers_ms` | The time of one metadata pass. Note this if it is slow. |
| `pass1_bytes` | The data volume of one pass. |
| `unseen` | The unread count. It proves the unread signal works. |
| `in_30_day_window` | How many of the window messages are inside 30 days. |
| `capabilities_after_login` | The commands the server offers after login. |
| `cap_qresync` | `True` means cheap resync is possible after a drop. |
| `cap_uidplus` | `True` means UIDs stay stable. |
| `errors` | Any failure text. |

## Step 5. Send the result back

Send the three `.txt` reports.

The password is not in the report. The address is masked. The command list is in the report.

## What the probe does not test

- It does not test 25 accounts at the same time.
- It does not test provider rate limits over hours.
- It does not test OAuth.

A rate limit shows as an error. If you see one, run the same provider again after one hour.

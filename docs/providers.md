# Mail providers

InboxRove has presets (settings that are ready to use) for three IMAP providers. They are in `packages/connector-imap/src/presets.ts`. Each value has its source, or the mark "not verified". No preset has been tested with a real account yet.

These values are the same for all three:

- **Port and encryption:** port 993, with TLS from the first byte.
- **Connections:** InboxRove opens at most 2 at the same time for one account. One is for the sync, and one is for a connection test.
- **Interval:** InboxRove looks for new mail every 300 seconds. No provider gives an interval, so this is our own value. Not verified.

An app password is a long random password that works for one app only. InboxRove always needs one. Do not use the normal password of your account.

## Gmail

- **Server:** `imap.gmail.com`. Source: [Google, IMAP](https://developers.google.com/gmail/imap/?hl=en), checked 2026-12-26.
- **Connection limit:** 15 mail programs for one account. Source: [Gmail Help](https://support.google.com/mail/answer/7126229?hl=en), checked 2026-12-19. IMAP is always on.
- **App password:** needs 2-Step Verification. Google deletes all app passwords when you change the password of the account. A work or school account, or an account with Advanced Protection, can have no app passwords. Source: [Google Account Help](https://support.google.com/accounts/answer/185833), checked 2026-11-09.
- **Download limit:** 2,500 MB each day with IMAP. Above that, Gmail can block the account for up to 24 hours. Source: [Google Workspace](https://knowledge.workspace.google.com/admin/gmail/gmail-bandwidth-limits?hl=en), checked 2026-12-25.
- **Session:** ends after about 24 hours. Source: [Google, IMAP](https://developers.google.com/gmail/imap/?hl=en), checked 2026-12-26.

## AOL

- **Server:** `imap.aol.com`. Not verified. The [AOL help page](https://help.aol.com/articles/download-your-email-from-aol-mail-with-imap) has the values, but its text was not readable on 2026-12-26.
- **Connection limit:** not known.
- **App password:** create it on the security page of your AOL account. Not verified.

## mail.com

- **Server:** `imap.mail.com`. Source: [mail.com, IMAP server data](https://support.mail.com/pop-imap/imap/server.html), checked 2026-12-26.
- **Premium:** mail.com says that IMAP is for Premium customers only. An account that already works with IMAP in another mail program is fine. Source: [mail.com, POP3 and IMAP](https://support.mail.com/pop-imap/toggle.html), checked 2026-12-26.
- **Port 143:** mail.com also has port 143 with STARTTLS (the connection starts open and then changes to TLS). InboxRove does not use it. You can keep it in another mail program.
- **Off by default:** turn IMAP on in the mail.com settings, under "POP3 & IMAP". mail.com turns it off again when nobody uses it for a long time. Source: the same page.
- **Connection limit:** not known.
- **App password:** needs two-factor authentication. Source: [mail.com, application-specific passwords](https://support.mail.com/security/2fa/application-specific-passwords.html), checked 2026-12-26.

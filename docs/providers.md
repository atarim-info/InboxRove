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

**With the Google sign-in.** A Gmail account can also use the Gmail API and the sign-in page of Google (OAuth2), without an app password. First register InboxRove at Google: see [Sign in with Google](runbook/google-sign-in.md).

- **Permission:** only `gmail.readonly`. It cannot change mail. Google permits full messages with it, but the sync asks only for headers, labels and the snippet. InboxRove asks for the full text of a message only when you open it. See [How the sync works](sync.md#the-full-text-of-a-message).
- **Speed:** Google permits 6,000 units each minute for one user, and one message costs 20 units. So InboxRove reads 240 messages each minute. The first check of a full Inbox takes about 4 minutes. Source: [Google, Gmail API usage limits](https://developers.google.com/workspace/gmail/api/reference/quota), checked 2026-12-27.
- **Differences:** InboxRove lists the newest 1,000 messages of the Inbox, and then reads only the changes. If there are more messages than that, a message that you delete does not bring an older one into the list.
- **Snippet:** the short text comes from Google. With the narrower permission `gmail.metadata`, none of 574 messages of a real account had one. With `gmail.readonly`, 551 of 552 messages had one (2026-12-28).

## AOL

- **Server:** `imap.aol.com`. Not verified. The [AOL help page](https://help.aol.com/articles/download-your-email-from-aol-mail-with-imap) has the values, but its text was not readable on 2026-12-26.
- **Connection limit:** not known.
- **App password:** create it on the security page of your AOL account. Not verified.

- **Google-like sign-in (OAuth2):** not possible now. Yahoo gives this access only to programs that it approved. Source: [Yahoo, developer access](https://senders.yahooinc.com/developer/developer-access), checked 2026-12-26.

## mail.com

- **Server:** `imap.mail.com`. Source: [mail.com, IMAP server data](https://support.mail.com/pop-imap/imap/server.html), checked 2026-12-26.
- **Premium:** mail.com says that IMAP is for Premium customers only. An account that already works with IMAP in another mail program is fine. Source: [mail.com, POP3 and IMAP](https://support.mail.com/pop-imap/toggle.html), checked 2026-12-26.
- **Port 143:** mail.com also has port 143 with STARTTLS (the connection starts open and then changes to TLS). InboxRove does not use it. You can keep it in another mail program.
- **Off by default:** turn IMAP on in the mail.com settings, under "POP3 & IMAP". mail.com turns it off again when nobody uses it for a long time. Source: the same page.
- **Connection limit:** not known.
- **App password:** needs two-factor authentication. Source: [mail.com, application-specific passwords](https://support.mail.com/security/2fa/application-specific-passwords.html), checked 2026-12-26.

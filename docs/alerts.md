# Alerts

There are two kinds: notifications of your browser, and alerts with ntfy.

## Notifications in the browser

When messages arrive, the web page shows a notice, for example "3 in Work, 1 in Home". It has the number for each mailbox, but no sender and no subject.

To see it also as a notification of your computer, select "Notify me" in the toolbar, then permit it in the browser.

- A tab of InboxRove must be open. It can be in the background.
- Messages that arrived while no tab was open give no notification. The column "New" still counts them.
- The browser permits this only for `https:` or `http://localhost`.
- To stop it, change the permission for this site in the settings of your browser.

## Alerts with ntfy

InboxRove can send alerts to your phone or computer with [ntfy](https://docs.ntfy.sh/). ntfy is a small open-source service: a program sends a text to a topic, and each device that follows the topic shows it.

An alert has only a generic text, for example "2 new messages in 1 account". It never has a sender, a subject, an address or an account name. The code accepts only numbers for the text.

## Set up

1. Choose a server. Use your own ntfy server, or `https://ntfy.sh`.
2. Choose a topic name with letters, numbers, `_` or `-`. On a public server, everybody who knows the name can read the topic. So use a long random name.
3. Follow the topic in the ntfy app.
4. Set `NTFY_URL` and `NTFY_TOPIC` for the worker. If the topic needs a sign-in, also set `NTFY_TOKEN` or `NTFY_TOKEN_FILE`.
5. Start the worker again.

For your own server in a private network, also set `NTFY_ALLOWED_PRIVATE_NETWORKS`. An address with `http:` is possible only together with this setting, because the token travels without encryption.

## Alert for new mail

After each check that finds new mail, InboxRove sends one alert for the account, for example "2 new messages in 1 account".

- The first check of a new account sends no alert.
- No message is in two alerts. Messages that you acknowledged before the alert are not in it.
- If the alert server does not work at that moment, this alert is lost. The new count in the web page stays correct.
- `NEW_MAIL_ALERTS=off` turns these alerts off.

## Alert for an account that stopped

InboxRove sends one alert when an account has no complete check for 2 hours. It sends one more alert when the account works again.

- `STOPPED_ALERT_HOURS` changes the 2 hours. `0` turns the alert off.
- After an alert, the same account gets no second one for 6 hours. `STOPPED_ALERT_QUIET_HOURS` changes this.
- A paused account gets no alert.
- After the start of the worker, InboxRove waits 10 minutes before the first alert.
- If the worker itself does not run, nothing can send an alert. To see this, let a monitoring program open `/readyz`.

## Rules

- InboxRove connects only to the server in `NTFY_URL`. It uses the same address checks as for mail servers. See [Permitted mail servers](configuration.md#permitted-mail-servers).
- It does not follow a redirect to another server.
- An alert server that does not work never stops the mail sync.

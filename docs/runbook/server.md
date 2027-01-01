# Install on a Server

This runbook installs InboxRove on a server on the internet. You need it for a phone that uses InboxRove outside your home. Read the [pilot runbook](pilot.md) first. Its commands for the backup, the restore and the upgrade are the same here.

```text
Phone   -> Traefik -> BFF      -> API     (open for everybody, but each request needs a signature)
Browser -> Traefik -> web page -> API     (only from your home address and your VPN)
```

Traefik is an HTTPS proxy. It gets the certificates and sends each name to the correct program.

## Before you start

You need:

- Docker with Compose 2.24 or later
- a running Traefik 3 that reads the labels of Docker containers, with a certificate resolver
- two names in your DNS with the address of the server, for example `inbox.example.test` and `phone.example.test`

Traefik must see the real address of the visitor. If another proxy is before Traefik, the list of the permitted networks does not work.

## Settings

1. Get the code on the server: `git clone https://github.com/atarim-info/InboxRove.git`, then `cd InboxRove`.
2. Copy `infra/server.env.example` to `infra/server.env`.
3. Write your values in `infra/server.env`. To find the subnet of the network of Traefik, run `docker network inspect <network>`.
4. Make the data folder from `PILOT_DIR`. Only its user can open it: `chmod 700`.
5. Set the variables in each new terminal:

```bash
export COMPOSE_FILE=infra/compose.pilot.yaml:infra/compose.server.yaml
export COMPOSE_ENV_FILES=infra/server.env
```

## Install

Do steps 4 to 8 of [Install](pilot.md#install). Then do these checks:

1. Open `https://<WEB_HOST>` at home. The sign-in page must open.
2. Open `https://<WEB_HOST>` on a phone without Wi-Fi and without VPN. It must show `Forbidden`.
3. Open `https://<PHONE_HOST>/api/accounts` on the same phone. It must show `unauthenticated`.
4. Run `docker ps`. No container of InboxRove must show a port with `0.0.0.0`.

**Attention:** Docker opens a published port also when the firewall `ufw` blocks it. For this reason, `infra/compose.server.yaml` publishes no port.

## Move InboxRove from another computer

Only one worker can run for the same mailboxes. So stop the old computer first.

1. On the old computer, stop the program: `docker compose stop api worker`.
2. Make a backup there: `docker compose run --rm tools /app/scripts/ops-backup.mjs`.
3. Copy these files to the same places in the data folder of the server. Use an encrypted connection, such as `scp`:
   - `secrets/` (all files)
   - `state/`
   - `settings.env`
   - `backups/inboxrove.archive.gz`
4. On the server, build the images: `docker compose --profile tools build`.
5. Do steps 2 to 5 of [Restore](pilot.md#restore) on the server.
6. Open the web page and sign in with the same password. Look at the page "Accounts". Each account must show `OK` after some minutes.
7. On the old computer, run `docker compose down`. Do not add `-v`. Keep the old data for some days.

If you use the Google sign-in:

1. Add `https://<WEB_HOST>/api/accounts/oauth/gmail/callback` in the Google console. See [Sign in with Google](google-sign-in.md).
2. Set `GMAIL_OAUTH_REDIRECT_URI` in `settings.env` to the same address.
3. Run `docker compose up -d --wait`.

To go back, run `docker compose down` on the server, then `docker compose up -d --wait` on the old computer. The old computer does not have the stars and the new accounts from the server.

## Lost phone

1. Open the web page. Select "Phones", then "Block".
2. The next request of this phone fails, and the app deletes its key.

## Problems

| Problem                                 | Action                                                                                             |
| --------------------------------------- | -------------------------------------------------------------------------------------------------- |
| The web page shows `Forbidden` at home  | Your home address changed. Correct `WEB_ALLOWED_NETWORKS`, then run `docker compose up -d --wait`. |
| `404 page not found`                    | Traefik does not know the name. Look for an error in the Traefik log. Check `PROXY_NETWORK`.       |
| The browser warns about the certificate | Check the DNS name, `PROXY_CERT_RESOLVER` and the Traefik log.                                     |
| The app shows "too many attempts"       | Check `PROXY_SUBNET`. With a wrong value, all phones share one limit.                              |
| The web page makes no code for a phone  | Check `PHONE_HOST`, then run `docker compose up -d --wait`.                                        |

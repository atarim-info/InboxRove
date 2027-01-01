# Install and Operate the Pilot

This runbook installs InboxRove on one computer. Docker runs all parts. Only this computer can open the web page.

You need Git and Docker with Compose 2.24 or later. You do not need Node.js or `pnpm`.

## Parts

| Service  | Work                                                                              |
| -------- | --------------------------------------------------------------------------------- |
| `web`    | Gives the web page, and sends the requests to the API. The only part with a port. |
| `api`    | Answers the web page. It has no connection to the internet.                       |
| `worker` | Reads the mailboxes.                                                              |
| `mongo`  | The database. Only the API, the worker and `tools` can reach it.                  |
| `tools`  | Runs the maintenance commands. It does not run all the time.                      |

The database is in a Docker volume (a storage area of Docker). All other data is in one folder, `pilot-data`:

| Path           | Content                                                                                |
| -------------- | -------------------------------------------------------------------------------------- |
| `secrets/`     | The credential key and two other secrets. Never put this folder in Git or in a backup. |
| `state/`       | The list of the disconnected accounts. See the [backup runbook](backup-restore.md).    |
| `backups/`     | The database backups.                                                                  |
| `settings.env` | Your settings. You make this file only if you want to change a default.                |

## Before each command

Do all steps in the folder of the repository. Set this variable in each new terminal, so that Docker finds the correct file:

```bash
export COMPOSE_FILE=infra/compose.pilot.yaml
```

In PowerShell on Windows:

```powershell
$env:COMPOSE_FILE = "infra/compose.pilot.yaml"
```

Only on Linux: if `id -u` does not show `1000`, also run `export PILOT_USER=$(id -u):$(id -g)`.

You can change two more values in the same way:

- `PILOT_DIR` is the folder for the secrets, the backups and the settings. The default is `pilot-data` in the repository. Git ignores this folder. Use an absolute path for a different folder.
- `PILOT_PORT` is the port of the web page. The default is `3000`.

## Install

1. Get the code: `git clone https://github.com/atarim-info/InboxRove.git`, then `cd InboxRove`.
2. Set the variables of the section above.
3. Make the folder: `mkdir pilot-data`.
4. Build the images: `docker compose --profile tools build`.
   The web page shows the version below its name. To show also the commit ID (the exact state of the code), first set the variable `VITE_APP_COMMIT` to the result of `git rev-parse HEAD`.
5. Create the secrets and the database: `docker compose run --rm tools /app/scripts/pilot-setup.mjs`.
6. Copy `pilot-data/secrets/vault.key` to a safe place, for example a password manager. Without this file, nobody can decrypt your mail passwords.
7. Create the owner: `docker compose run --rm tools /app/scripts/owner-provision.mjs`. Type a new password with at least 12 characters, two times.
8. Start InboxRove: `docker compose up -d --wait`.
9. Open `http://localhost:3000/readyz`. It must show `{"status":"ok"}`. After the start, this can take 30 seconds.
10. Open `http://localhost:3000` and sign in.
11. Add your first account.

Docker starts InboxRove again after a restart of the computer, if Docker itself starts.

## Settings

1. Write the settings in `pilot-data/settings.env`, one `NAME=value` in each line. The [configuration page](../configuration.md) has all names. For example, `IMAP_ALLOWED_HOSTS=imap.example.test` permits one more mail server.
2. Run `docker compose up -d --wait`.

Do not change the names that `infra/compose.pilot.yaml` sets, such as `MONGO_URI`. The [alerts page](../alerts.md) tells you how to get alerts on your phone.

## Stop and start

- Stop: `docker compose down`. The data stays.
- Start: `docker compose up -d --wait`.

**Never add `-v` to `down`.** It deletes the database.

## Backup

1. Run `docker compose run --rm tools /app/scripts/ops-backup.mjs`.
2. Copy `pilot-data/backups/inboxrove.archive.gz` to another disk, with a date in the name. The next backup writes over the old file.

A backup has private mail data. Do not keep it together with `vault.key`. No backup is automatic.

## Restore

**A restore replaces the current data.**

1. Copy the backup file to `pilot-data/backups/inboxrove.archive.gz`.
2. Run `docker compose stop api worker`.
3. Run `docker compose run --rm tools /app/scripts/ops-restore.mjs`. The output must contain `mode=reconciled`. If it does not, read the [backup runbook](backup-restore.md).
4. Run `docker compose run --rm tools /app/scripts/pilot-setup.mjs`. An older backup can need a migration (a change of the database format).
5. Run `docker compose up -d --wait`, and sign in again.

## Upgrade

1. Make a backup, and copy it to another disk.
2. Get the new code: `git pull`.
3. If you use `VITE_APP_COMMIT`, set it to the new result of `git rev-parse HEAD`.
4. Build the new images: `docker compose --profile tools build`.
5. Run `docker compose stop api worker`.
6. Run `docker compose run --rm tools /app/scripts/pilot-setup.mjs`. It keeps your secrets and migrates the database.
7. Run `docker compose up -d --wait`.
8. Open `http://localhost:3000/readyz`.

To go back to the old version, get the old code, do steps 3, 4 and 5, and then do the restore steps with the backup from step 1.

## Change the credential key

1. Make a backup.
2. Run `docker compose stop api worker`.
3. Run `docker compose run --rm tools /app/scripts/vault-rotate.mjs`.
4. Copy the new `pilot-data/secrets/vault.key` to a safe place.
5. Run `docker compose up -d --wait`.

The [key runbook](keys.md) has more information, for example about old keys.

## Check a real mailbox

`docker compose run --rm tools /app/scripts/verify-live.mjs gmail` checks that InboxRove does not change a mailbox. See [Check a real mailbox](verify-live.md). The report is in `pilot-data/live-check-reports/`.

## Problems

| Problem                                    | Action                                                                                                                    |
| ------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------- |
| `bind source path does not exist`          | Make the folder `pilot-data`, or correct `PILOT_DIR`.                                                                     |
| `EACCES: permission denied`                | On Linux, set `PILOT_USER` as in "Before each command".                                                                   |
| `port is already allocated`                | Another program uses the port. Set `PILOT_PORT` to another number.                                                        |
| `/readyz` shows `worker_inactive`          | Wait 30 seconds. Then read `docker compose logs worker`.                                                                  |
| `SCHEMA_VERSION_MISMATCH` in the log       | Do steps 4 to 6 of "Upgrade".                                                                                             |
| The sign-in works, but the page asks again | Use `localhost` in the address. The browser does not keep the session cookie on another address without TLS (encryption). |

## Access from another computer

For a server on the internet, see the [server runbook](server.md). For a computer at home, this runbook does not include it. The port is open only for this computer. For another computer, you need a private network (VPN) and an address with TLS. Set `PILOT_ORIGIN` to that address, for example `https://mail.example.test`.

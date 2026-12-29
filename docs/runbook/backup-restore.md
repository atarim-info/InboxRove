# Backup and Restore Runbook

## Rules

1. **Keep the encryption key outside the backup.** Never store `VAULT_KEY_FILE` in the same directory or archive as MongoDB backups. A backup needs the key version that was active when you made it. See the [key runbook](keys.md).
2. **Keep the deletion ledger outside the backup.** The deletion ledger is the list of disconnected accounts. It is a file (`DELETION_LEDGER_FILE`, default `secrets/deletion-ledger.json`) and also the `deletion_ledger` collection. A restore uses the file, because the collection goes back to its older copy.
3. **Protect backup files.** They contain private mail metadata. Git ignores `backups/` and `secrets/`.
4. **Stop the API and the worker before a restore.** A running worker can sync an account that the restore brings back.

## Settings

| Variable               | Default                                     | Description                                                  |
| ---------------------- | ------------------------------------------- | ------------------------------------------------------------ |
| `MONGO_URI`            | `mongodb://127.0.0.1:27017/?replicaSet=rs0` | Database to back up or restore. `MONGO_URI_FILE` also works. |
| `MONGO_DB_NAME`        | `inboxrove`                                 | Database name.                                               |
| `BACKUP_FILE`          | `backups/inboxrove.archive.gz`              | Backup file to write or read.                                |
| `DELETION_LEDGER_FILE` | `secrets/deletion-ledger.json`              | Deletion ledger file.                                        |

The commands use `mongodump` and `mongorestore` from the MongoDB Database Tools. If the tools are not installed, the commands use the `mongo` container in `infra/compose.dev.yaml`. They do this only for a local `MONGO_URI` without a login, on the port that the container publishes (`MONGO_PORT`, default `27017`). For any other database, install the tools.

## Backup

```bash
BACKUP_FILE=backups/inboxrove-2026-12-01.archive.gz pnpm ops:backup
```

A backup does not have the full texts of the messages that you opened. InboxRove keeps them for one hour only.

If the backup fails, the command exits with an error and keeps the previous file. A database without collections is a failure.

If no account was ever disconnected, the backup creates an empty deletion ledger file. It does not do this after a restore with a missing or damaged ledger, because the database can then miss a deletion.

## Restore

**A restore replaces the current data in the database.**

1. Stop the API and the worker.
2. Run the restore:

   ```bash
   BACKUP_FILE=backups/inboxrove-2026-12-01.archive.gz \
   DELETION_LEDGER_FILE=secrets/deletion-ledger.json \
   pnpm ops:restore
   ```

3. Check that the output contains `mode=reconciled`. The command has then removed every account in the deletion ledger.
4. Run `pnpm db:migrate`. An older backup can have an older schema version.
5. Start the API and the worker.
6. Sign in again. A restore ends all owner sessions.

If the command prints `No documents were restored`, the database name did not match the backup. Check `MONGO_DB_NAME` and `BACKUP_FILE`.

## Maintenance mode

If the restore is not safe, the command pauses every active account, prints `mode=maintenance` and exits with an error. No connector runs for a paused account.

| Reason           | Cause                                | Action                                                                         |
| ---------------- | ------------------------------------ | ------------------------------------------------------------------------------ |
| `ledger_missing` | The deletion ledger file is missing. | Find the latest ledger file and run the restore again.                         |
| `ledger_invalid` | The deletion ledger file is damaged. | Repair or replace the file and run the restore again.                          |
| `restore_failed` | `mongorestore` did not finish.       | Read the error above the message. Correct the cause and run the restore again. |

If the command prints `Accounts can still be active`, it could not reach the database after three attempts, so it did not pause the accounts. Do not start the API or the worker. Check the database and run the restore again.

If you cannot recover the ledger, do not resume the accounts. First compare them with the accounts that you disconnected after the backup.

## Restore drill

`packages/db/test/integration/backup.integration.test.ts` runs both commands in CI. It makes a backup, disconnects an account, restores, and checks that the account stays deleted.

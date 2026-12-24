# Backup and Restore Runbook

## Rules

1. **Keep the encryption key outside the backup.** Never store `VAULT_KEY_FILE` in the same directory or archive as MongoDB backups.
2. **Keep the deletion ledger outside the backup.** Account disconnections write to `DELETION_LEDGER_FILE` (default: `secrets/deletion-ledger.json`) as well as the `deletion_ledger` collection.
3. **Fail closed if the ledger is missing.** If `DELETION_LEDGER_FILE` is unavailable during a restore, `ops:restore` places all accounts into `paused` maintenance mode until the owner reconciles them.

## Backup

```bash
BACKUP_FILE=backups/inboxrove-2026-12-01.archive.gz pnpm ops:backup
```

Uses `mongodump --gzip --archive` (falling back to the `mongo` container in `infra/compose.dev.yaml` if `mongodump` is not installed on the host).

## Restore

```bash
BACKUP_FILE=backups/inboxrove-2026-12-01.archive.gz \
DELETION_LEDGER_FILE=secrets/deletion-ledger.json \
pnpm ops:restore
```

`ops:restore` runs `mongorestore --drop --gzip --archive` and then invokes `reconcileRestoredDatabase` so any account disconnected after the backup stays deleted.

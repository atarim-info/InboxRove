# Credential Key Runbook

InboxRove encrypts each mail password and token with AES-256-GCM. The key is in a file outside the database. The database holds only the ciphertext (the encrypted text), the nonce (a random value for each encryption) and the key version.

If you lose the key, nobody can decrypt the credentials. You must then enter every mail password again.

## Key file

The setting `VAULT_KEY_FILE` gives the path. The default of the command is `secrets/vault.key`. Each line is `version:key`. The key is 32 random bytes in base64. The highest version encrypts new credentials.

- Do not write a key by hand. Use the command below.
- Keep a copy in a safe place, such as a password manager.
- Do not keep the copy together with the database backups.
- On Linux and macOS, only your user can read the file. On Windows, the file gets the permissions of its folder. Check them.

## Create the first key

1. Run `pnpm db:migrate`.
2. Run `pnpm vault:rotate`. It creates the key file if the file does not exist.
3. Copy the key file to a safe place.

If the database already has credentials, the command does not create a new key. Restore the correct key file.

If the command says that the key file is not valid, the file can have the format from before version 4 of the database schema. No credential used that format. If you have not connected an account, delete the file and run the command again.

## Change the key

1. Stop the API and the worker. They must not save or read a password during the change.
2. Make a database backup with `pnpm ops:backup`.
3. Run `pnpm vault:rotate`.
4. Check that the output says that the new key version is active.
5. Copy the new key file to a safe place.
6. Start the API and the worker.

The command encrypts every credential again. It removes the old key from the key file only after the new key can read every credential. It keeps the previous key file as `vault.key.before-v<version>`.

If the command stops in the middle, run it again. It then finishes the same change.

## Delete an old key

Database backups from before the change need the old key. Keep `vault.key.before-v<version>` until you delete those backups. Then delete the file.

If somebody saw the old key, a new key is not enough. That person can decrypt an older backup. Do these steps:

1. Change the key.
2. Delete the old backups and the old key file.
3. Change the mail passwords at the providers.

## Restore an older backup

1. Restore the backup. See the [backup runbook](backup-restore.md).
2. Open `vault.key.before-v<version>` and copy its line into the current key file as a new line.
3. Run `pnpm vault:rotate`. It encrypts the credentials with the newest key and removes the old line.

## Errors

| Message                              | Action                                                                                               |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| `The key file is missing`            | Copy the key file back from your safe place.                                                         |
| `The vault has no key with version`  | Add the line of that version from the older key file.                                                |
| `The credential cannot be decrypted` | The key is wrong or the stored data changed. Use the correct key file, or connect the account again. |
| `does not use the new key yet`       | The API or the worker saved a credential during the change. Stop them and run the command again.     |
| `Another key rotation is running`    | Wait. If no rotation is running, delete the `.lock` file and run the command again.                  |

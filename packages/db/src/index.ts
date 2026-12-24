export const WORKSPACE_PACKAGE = "@inboxrove/db";
export {
  readDeletionLedgerFile,
  reconcileRestoredDatabase,
  recordAccountDeletion,
  type DeletionLedgerEntry,
  type DeletionLedgerFile,
} from "./backup.js";
export { decodeInt64, encodeInt64 } from "./int64.js";
export { connectAndMigrate, migrateDatabase, readSchemaVersion } from "./migrate.js";
export {
  COLLECTIONS,
  COLLECTION_SPECS,
  CURRENT_SCHEMA_VERSION,
  type CollectionSchemaSpec,
} from "./schema.js";
export { withDbTransaction } from "./transaction.js";

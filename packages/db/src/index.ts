export const WORKSPACE_PACKAGE = "@inboxrove/db";
export {
  connectAndReconcile,
  prepareBackup,
  readDeletionLedgerFile,
  reconcileRestoredDatabase,
  recordAccountDeletion,
  type DeletionLedgerEntry,
  type DeletionLedgerFile,
  type MaintenanceReason,
  type ReconcileResult,
} from "./backup.js";
export { acknowledgeAccount, type SeenState } from "./acknowledge.js";
export { readHeartbeat, recordHeartbeat } from "./heartbeat.js";
export {
  closeStoppedAlert,
  findWatchedAccounts,
  openStoppedAlert,
  type WatchedAccount,
} from "./stopped-alert.js";
export {
  FRESHNESS_LIMIT_MS,
  calculateFreshness,
  findArrivals,
  type Arrival,
  type FreshnessGroup,
  type FreshnessReport,
} from "./freshness.js";
export { claimNewMailAlert } from "./new-mail-alert.js";
export { reconnectAccount, type NewSignIn, type ReconnectResult } from "./reconnect.js";
export { requestRefresh, type RefreshResult } from "./refresh.js";
export {
  listMessages,
  type MessagePage,
  type MessagePosition,
  type MessageQuery,
} from "./message-list.js";
export {
  createGmailAccount,
  createImapAccount,
  listAccounts,
  updateAccount,
  type AccountChanges,
  type NewGmailAccount,
  type NewImapAccount,
} from "./account.js";
export {
  findCredential,
  renewCredential,
  saveCredential,
  type StoredCredential,
} from "./credential.js";
export {
  listAllCredentials,
  replaceCredential,
  type AccountCredential,
} from "./credential-rotation.js";
export { connectDatabase, type DatabaseConnection, type Db } from "./connection.js";
export { describeHealth, recordSyncFailure, type AccountHealth } from "./health.js";
export {
  LEASE_MS,
  claimDueAccount,
  leaseFilter,
  releaseLease,
  renewLease,
  type AccountLease,
} from "./lease.js";
export {
  disconnectAccount,
  finishDisconnects,
  pauseAccount,
  resumeAccount,
  type LifecycleResult,
} from "./lifecycle.js";
export { LeaseLostError, fenceAccount } from "./fence.js";
export {
  MAX_STAGE_PAGES,
  ScanReplacedError,
  StageFullError,
  commitCursor,
  readCheckpoint,
  readStagedPages,
  stagePage,
  startScan,
  type NewScan,
  type StagedPage,
  type SyncCheckpoint,
  type SyncMode,
  type SyncScan,
} from "./stage.js";
export {
  canUseGoogleSignIn,
  findAccount,
  findMessage,
  markImportant,
  type ImapConfig,
  type MailAccountDoc,
  type MailMessageDoc,
} from "./mail.js";
export {
  MESSAGE_LIMIT,
  WINDOW_DAYS,
  countNewMessages,
  countNewMessagesOf,
  publishScan,
  type Publication,
} from "./publish.js";
export {
  findMessageText,
  findTextProblem,
  finishTextRequest,
  requestMessageText,
  type MessageTextState,
  type TextClaim,
  type TextProblem,
} from "./message-text.js";
export { claimTextRequest } from "./text-claim.js";
export { decodeInt64, encodeInt64 } from "./int64.js";
export { connectAndMigrate, migrateDatabase, readSchemaVersion } from "./migrate.js";
export { ownerCollection, type OwnedDoc, type OwnerCollection } from "./owner-collection.js";
export { findLocalOwner, provisionLocalOwner, type LocalOwner } from "./owner.js";
export {
  COLLECTIONS,
  COLLECTION_SPECS,
  CURRENT_SCHEMA_VERSION,
  type CollectionSchemaSpec,
} from "./schema.js";
export { isDatabaseUnavailable } from "./unavailable.js";
export { withDbTransaction } from "./transaction.js";
export {
  deleteDevice,
  deviceExpiry,
  findDevice,
  listDevices,
  pairDevice,
  savePairingCode,
  takeNonce,
  touchDevice,
  type OwnerDeviceDoc,
} from "./device.js";
export {
  createOwnerSession,
  deleteOwnerSession,
  findOwnerSession,
  type OwnerSession,
} from "./session.js";

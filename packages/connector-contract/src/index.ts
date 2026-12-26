export const WORKSPACE_PACKAGE = "@inboxrove/connector-contract";
export { ConnectorError, type ConnectorErrorCode, type HealthCode } from "./errors.js";
export {
  FIELD_LIMITS,
  MAX_PAGE_ROWS,
  type AuthenticationMode,
  type BaselineSession,
  type BaselineWindow,
  type ConnectionTestResult,
  type ConnectorCapabilities,
  type MailConnector,
  type MessageRow,
  type MetadataField,
  type PageRequest,
  type SyncPage,
} from "./connector.js";
export {
  cleanText,
  decodeBytes,
  normalizeHeaders,
  readHeaderFields,
  type NormalizedHeaders,
} from "./headers.js";

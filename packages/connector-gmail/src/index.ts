export const WORKSPACE_PACKAGE = "@inboxrove/connector-gmail";
// Do not export GoogleClient. Each request must go through its read-only guard.
export { GmailConnector, type GmailConnectorOptions } from "./gmail-connector.js";
export {
  GMAIL_SCOPE,
  createAuthorizationUrl,
  signInCodeSecret,
  type AuthorizationRequest,
  type SignInCode,
} from "./oauth.js";

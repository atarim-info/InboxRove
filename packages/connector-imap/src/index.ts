export const WORKSPACE_PACKAGE = "@inboxrove/connector-imap";
// Do not export ImapFlow or the class of the guarded client. Other packages must get a client
// only from this function, so that each command goes through the guard.
export {
  createReadOnlyImapClient,
  type ReadOnlyImapClient,
  type ReadOnlyImapOptions,
} from "./guarded-client.js";
export { ForbiddenCommandError } from "./command-policy.js";
export { ConnectionLimiter } from "./connection-limiter.js";
export {
  PROVIDER_PRESETS,
  type Evidence,
  type PresetTopic,
  type ProviderPreset,
} from "./presets.js";
export {
  DestinationError,
  DestinationPolicy,
  type DestinationPolicyOptions,
} from "./destination-policy.js";
export { toHealthCode } from "./error-map.js";
export {
  ImapConnector,
  type ImapConnectorOptions,
  type LongSnippetFacts,
} from "./imap-connector.js";

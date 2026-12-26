export const WORKSPACE_PACKAGE = "@inboxrove/connector-imap";
// Do not export ImapFlow or the class of the guarded client. Other packages must get a client
// only from this function, so that each command goes through the guard.
export {
  createReadOnlyImapClient,
  type ReadOnlyImapClient,
  type ReadOnlyImapOptions,
} from "./guarded-client.js";
export { ForbiddenCommandError } from "./command-policy.js";

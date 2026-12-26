export const WORKSPACE_PACKAGE = "@inboxrove/test-kit";
export {
  DEV_SEED_ACCOUNTS,
  buildSeedMessagesForAccount,
  formatRfc822Message,
  type SeedAccount,
  type SeedMessageSpec,
} from "./seed-fixtures.js";
export {
  runReadOnlyImapSmoke,
  type ImapConfig,
  type ImapSmokeSummary,
} from "./imap-smoke-client.js";
export { seedDevMailboxes, type DevSeedOptions, type DevSeedResult } from "./smtp-seeder.js";
export { loadApiOperations, type ApiOperation } from "./api-contract.js";
export { MOCK_WRONG_PASSWORD, startMockApi } from "./mock-api.js";
export { FIXTURE_INTERNAL_DATE, HEADER_FIXTURES, type HeaderFixture } from "./header-fixtures.js";
export {
  ImapTestServer,
  type ImapTestServerOptions,
  type TestServerMail,
} from "./imap-test-server.js";
export { FakeGoogle, type FakeFailure, type FakeGmailMail } from "./fake-google.js";

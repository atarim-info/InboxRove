import process from "node:process";
import { loadConfig, verifyStartup } from "@inboxrove/core";
import { DestinationPolicy } from "@inboxrove/connector-imap";
import { connectDatabase, finishDisconnects, readSchemaVersion } from "@inboxrove/db";
import { readKeyring } from "@inboxrove/vault";
import { buildApp } from "./app.js";
import { createApiLogger } from "./logger.js";

const settings = loadConfig();
const logger = createApiLogger(settings.LOG_LEVEL);
const connection = await connectDatabase(settings.MONGO_URI, settings.MONGO_DB_NAME);

try {
  const { config } = await verifyStartup({
    readSchemaVersion: () => readSchemaVersion(connection.db),
  });
  // Stops here if the key file is damaged, and not later when an account needs it.
  readKeyring(config.VAULT_KEY_FILE);
  // The API writes the deletion ledger, so the API completes these disconnects, not the worker.
  try {
    await finishDisconnects(connection, config.DELETION_LEDGER_FILE);
  } catch (err) {
    logger.error({ err }, "Cannot complete a disconnect. Check the file DELETION_LEDGER_FILE");
  }
  const { GMAIL_OAUTH_CLIENT_ID: clientId, GMAIL_OAUTH_REDIRECT_URI: redirectUri } = config;
  const app = await buildApp({
    connection,
    gmail: clientId && redirectUri ? { clientId, redirectUri } : undefined,
    phoneUrl: config.PHONE_URL,
    readKeys: () => readKeyring(config.VAULT_KEY_FILE),
    destinations: new DestinationPolicy({
      allowedHosts: config.IMAP_ALLOWED_HOSTS,
      allowedPrivateNetworks: config.IMAP_ALLOWED_PRIVATE_NETWORKS,
    }),
    deletionLedgerPath: config.DELETION_LEDGER_FILE,
    sessionSecret: config.SESSION_SECRET,
    ackTokenSecret: config.ACK_TOKEN_SECRET,
    allowedOrigins: config.ALLOWED_ORIGINS,
    logger,
  });
  await app.listen({ host: config.HOST, port: config.PORT });
  logger.info({ host: config.HOST, port: config.PORT }, "API started");

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      void app.close().then(() => connection.close());
    });
  }
} catch (err) {
  await connection.close();
  throw err;
}

import process from "node:process";
import { loadConfig, verifyStartup } from "@inboxrove/core";
import { connectDatabase, readSchemaVersion } from "@inboxrove/db";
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
  const app = await buildApp({
    db: connection.db,
    sessionSecret: config.SESSION_SECRET,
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

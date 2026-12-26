import process from "node:process";
import { DestinationPolicy } from "@inboxrove/connector-imap";
import { loadConfig, verifyStartup } from "@inboxrove/core";
import { connectDatabase, readSchemaVersion } from "@inboxrove/db";
import { readKeyring } from "@inboxrove/vault";
import { createWorkerLogger } from "./index.js";
import { startWorker } from "./worker.js";

const settings = loadConfig();
const logger = createWorkerLogger(settings.LOG_LEVEL);
const connection = await connectDatabase(settings.MONGO_URI, settings.MONGO_DB_NAME);

try {
  const { config } = await verifyStartup({
    readSchemaVersion: () => readSchemaVersion(connection.db),
  });
  // Stops here if the key file is damaged, and not later when an account needs it.
  readKeyring(config.VAULT_KEY_FILE);
  const worker = startWorker({
    connection,
    readKeys: () => readKeyring(config.VAULT_KEY_FILE),
    logger,
    concurrency: config.WORKER_CONCURRENCY,
    pollIntervalMs: config.POLL_INTERVAL_SECONDS * 1_000,
    imap: {
      destinations: new DestinationPolicy({
        allowedHosts: config.IMAP_ALLOWED_HOSTS,
        allowedPrivateNetworks: config.IMAP_ALLOWED_PRIVATE_NETWORKS,
      }),
    },
  });
  logger.info({ concurrency: config.WORKER_CONCURRENCY }, "Worker started");

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      void worker.stop().then(() => connection.close());
    });
  }
} catch (err) {
  await connection.close();
  throw err;
}

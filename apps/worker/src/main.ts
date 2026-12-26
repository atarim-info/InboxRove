import process from "node:process";
import { DestinationPolicy } from "@inboxrove/connector-imap";
import { loadConfig, verifyStartup, type AppConfig } from "@inboxrove/core";
import { connectDatabase, readSchemaVersion } from "@inboxrove/db";
import { NtfyNotifier } from "@inboxrove/notify";
import { readKeyring } from "@inboxrove/vault";
import { createWorkerLogger } from "./index.js";
import { startWorker, type AlertOptions } from "./worker.js";

const HOUR_MS = 3_600_000;

/** Returns undefined when the operator did not choose an alert server. */
function createAlerts(config: AppConfig): AlertOptions | undefined {
  const { NTFY_URL: url, NTFY_TOPIC: topic, NTFY_TOKEN: token } = config;
  if (!url || !topic) return undefined;
  const destinations = new DestinationPolicy({
    allowedHosts: [new URL(url).hostname],
    allowedPrivateNetworks: config.NTFY_ALLOWED_PRIVATE_NETWORKS,
  });
  return {
    notifier: new NtfyNotifier({ url, topic, token, destinations }),
    hasNewMailAlerts: config.NEW_MAIL_ALERTS === "on",
    stoppedAfterMs: config.STOPPED_ALERT_HOURS * HOUR_MS,
    quietMs: config.STOPPED_ALERT_QUIET_HOURS * HOUR_MS,
  };
}

/** The configuration check makes sure that both values are there, or none. */
function googleClient(config: AppConfig) {
  const { GMAIL_OAUTH_CLIENT_ID: clientId, GMAIL_OAUTH_CLIENT_SECRET: clientSecret } = config;
  return clientId && clientSecret ? { clientId, clientSecret } : undefined;
}

const settings = loadConfig();
const logger = createWorkerLogger(settings.LOG_LEVEL);
const connection = await connectDatabase(settings.MONGO_URI, settings.MONGO_DB_NAME);

try {
  const { config } = await verifyStartup({
    readSchemaVersion: () => readSchemaVersion(connection.db),
  });
  // Stops here if the key file is damaged, and not later when an account needs it.
  readKeyring(config.VAULT_KEY_FILE);
  const alerts = createAlerts(config);
  const worker = startWorker({
    alerts,
    connection,
    readKeys: () => readKeyring(config.VAULT_KEY_FILE),
    logger,
    concurrency: config.WORKER_CONCURRENCY,
    pollIntervalMs: config.POLL_INTERVAL_SECONDS * 1_000,
    gmail: googleClient(config),
    imap: {
      destinations: new DestinationPolicy({
        allowedHosts: config.IMAP_ALLOWED_HOSTS,
        allowedPrivateNetworks: config.IMAP_ALLOWED_PRIVATE_NETWORKS,
      }),
    },
  });
  logger.info(
    { concurrency: config.WORKER_CONCURRENCY, hasAlerts: Boolean(alerts) },
    "Worker started",
  );

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => {
      void worker.stop().then(() => connection.close());
    });
  }
} catch (err) {
  await connection.close();
  throw err;
}

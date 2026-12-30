import type { AppLogger } from "@inboxrove/core";
import { ConnectorError, type MailConnector } from "@inboxrove/connector-contract";
import { GmailConnector, type GmailConnectorOptions } from "@inboxrove/connector-gmail";
import {
  ConnectionLimiter,
  ImapConnector,
  PROVIDER_PRESETS,
  type ImapConnectorOptions,
} from "@inboxrove/connector-imap";
import {
  claimDueAccount,
  claimNewMailAlert,
  findAccount,
  findCredential,
  recordHeartbeat,
  releaseLease,
  renewCredential,
  renewLease,
  type AccountLease,
  type DatabaseConnection,
} from "@inboxrove/db";
import { decryptSecret, encryptSecret, type Keyring } from "@inboxrove/vault";
import type { Notifier } from "@inboxrove/notify";
import { createAccountJob } from "./account-job.js";
import { systemClock } from "./clock.js";
import { Scheduler } from "./scheduler.js";
import { runTextReader } from "./text-reader.js";
import { runWatchdog } from "./watchdog.js";

/** The API calls the worker inactive after 60 seconds without a heartbeat. */
const HEARTBEAT_INTERVAL_MS = 15_000;
/** For a mail server without a preset. */
const DEFAULT_MAX_CONNECTIONS = 1;

export interface WorkerOptions {
  readonly connection: Pick<DatabaseConnection, "client" | "db">;
  /** Reads the keys again for each pass, so that a key change needs no restart. */
  readonly readKeys: () => Keyring;
  readonly logger: AppLogger;
  readonly concurrency: number;
  readonly pollIntervalMs: number;
  /** Which mail servers the worker may use. Tests can also change the security and the time limit. */
  readonly imap: Pick<
    ImapConnectorOptions,
    "destinations" | "security" | "timeoutMs" | "onCommand"
  >;
  /** The registration of InboxRove at Google. Without it, Gmail API accounts do not work. */
  readonly gmail?:
    Pick<GmailConnectorOptions, "clientId" | "clientSecret" | "fetch" | "timeoutMs"> | undefined;
  /** Without this value, the worker sends no alerts. */
  readonly alerts?: AlertOptions | undefined;
}

export interface AlertOptions {
  readonly notifier: Notifier;
  readonly hasNewMailAlerts: boolean;
  /** Zero turns this alert off. */
  readonly stoppedAfterMs: number;
  readonly quietMs: number;
}

export interface RunningWorker {
  /** Stops all passes and waits for their end. The next worker continues at once. */
  stop(): Promise<void>;
}

/** Starts the regular sync of all accounts, and the heartbeat. */
export function startWorker(options: WorkerOptions): RunningWorker {
  const { connection, logger, concurrency, pollIntervalMs, alerts } = options;
  const { db } = connection;
  const limiter = new ConnectionLimiter();
  const onAlertError = (err: unknown) => logger.error({ err }, "Cannot send an alert");

  const scheduler = new Scheduler({
    leases: {
      claim: (now) => claimDueAccount(db, now),
      renew: (lease, now) => renewLease(db, lease, now),
      release: (lease, nextDueAt) => releaseLease(db, lease, nextDueAt),
    },
    runJob: createAccountJob({
      connection,
      clock: systemClock,
      connectorFor: (lease) => createConnector(options, limiter, lease, lease),
      onPublished: async ({ ownerId, accountId }) => {
        if (!alerts?.hasNewMailAlerts) return;
        try {
          const messageCount = await claimNewMailAlert(db, ownerId, accountId);
          if (messageCount === 0) return;
          // Do not wait: a slow alert server must not delay the sync.
          alerts.notifier
            .send({ type: "new_mail", accountCount: 1, messageCount })
            .catch(onAlertError);
        } catch (err) {
          onAlertError(err);
        }
      },
      onFailure: ({ accountId }, error) => {
        if (error instanceof ConnectorError) {
          logger.warn({ accountId, code: error.code }, "Sync failed");
        } else {
          logger.error({ accountId, err: error }, "Sync failed because of an internal error");
        }
      },
    }),
    clock: systemClock,
    concurrency,
    pollIntervalMs,
    onError: (stage, err) => logger.error({ stage, err }, "Scheduler step failed"),
  });
  scheduler.start();

  const stopping = new AbortController();
  const heartbeat = keepHeartbeat(options, stopping.signal);
  if (alerts && alerts.stoppedAfterMs > 0) {
    void runWatchdog({ ...alerts, db, clock: systemClock, onError: onAlertError }, stopping.signal);
  }
  const textReader = runTextReader(
    {
      db,
      clock: systemClock,
      connectorFor: ({ owner_id: ownerId, account_id: accountId }) =>
        createConnector(options, limiter, { ownerId, accountId }),
      onFailure: ({ account_id: accountId }, code) =>
        logger.warn({ accountId, code }, "Cannot read the text of a message"),
      onError: (err) => logger.error({ err }, "The text reader failed"),
    },
    stopping.signal,
  );
  return {
    stop: async () => {
      stopping.abort();
      await Promise.all([scheduler.stop(), heartbeat, textReader]);
    },
  };
}

async function keepHeartbeat(
  { connection, logger }: WorkerOptions,
  stopping: AbortSignal,
): Promise<void> {
  while (!stopping.aborted) {
    try {
      await recordHeartbeat(connection.db, systemClock.now());
    } catch (err) {
      logger.error({ err }, "Heartbeat failed");
    }
    await systemClock.sleep(HEARTBEAT_INTERVAL_MS, stopping);
  }
}

async function createConnector(
  { connection, readKeys, logger, imap, gmail }: WorkerOptions,
  limiter: ConnectionLimiter,
  { ownerId, accountId }: Pick<AccountLease, "ownerId" | "accountId">,
  /** Only the job with the lease can change the stored sign-in. */
  lease?: AccountLease,
): Promise<MailConnector> {
  const { db } = connection;
  const account = await findAccount(db, ownerId, accountId);
  const credential = await findCredential(db, ownerId, accountId);
  // Without a password, only the owner can solve the problem, as after a refused sign-in.
  if (!account || !credential) throw new ConnectorError("auth_failed");
  const secret = decryptSecret(readKeys(), credential, { ownerId, accountId });
  if (account.connector_kind === "gmail") {
    if (!gmail) throw new ConnectorError("unsupported");
    return new GmailConnector({
      ...gmail,
      secret,
      ...(lease && {
        saveSecret: (value: string) =>
          renewCredential(
            connection,
            lease,
            encryptSecret(readKeys(), value, { ownerId, accountId }),
            systemClock.now(),
          ),
      }),
    });
  }
  if (!account.imap_config) throw new ConnectorError("auth_failed");
  const { host, port, username } = account.imap_config;
  const preset = PROVIDER_PRESETS.find((item) => item.host === host);
  return new ImapConnector({
    ...imap,
    accountId,
    host,
    port,
    user: username,
    password: secret,
    maxConnections: preset?.maxConnections ?? DEFAULT_MAX_CONNECTIONS,
    limiter,
    onNoText: (facts) => logger.warn({ accountId, ...facts }, "A message has no readable text"),
    onLongSnippets: (facts) =>
      logger.info({ accountId, ...facts }, "Read more bytes for the missing snippets"),
  });
}

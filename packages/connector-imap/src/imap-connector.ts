import {
  ConnectorError,
  type ConnectionTestResult,
  type ConnectorCapabilities,
  type ConnectorErrorCode,
  type MailConnector,
} from "@inboxrove/connector-contract";
import type { ConnectionLimiter } from "./connection-limiter.js";
import { toHealthCode } from "./error-map.js";
import {
  createReadOnlyImapClient,
  type ReadOnlyImapClient,
  type ReadOnlyImapOptions,
} from "./guarded-client.js";

export interface ImapConnectorOptions extends ReadOnlyImapOptions {
  readonly accountId: string;
  /** The limit for this account, for example `maxConnections` of the provider preset. */
  readonly maxConnections: number;
  /** One limiter for the whole process. */
  readonly limiter: ConnectionLimiter;
}

const DEFAULT_TIMEOUT_MS = 30_000;

/** Reads one IMAP account. The two sync methods of `MailConnector` are not ready yet. */
export class ImapConnector implements Pick<
  MailConnector,
  "capabilities" | "testConnection" | "closeOrCancel"
> {
  private cancellation = new AbortController();

  constructor(private readonly options: ImapConnectorOptions) {}

  capabilities(): ConnectorCapabilities {
    return {
      authenticationModes: ["password"],
      metadataFields: ["from", "to", "subject", "receivedAt", "unread", "snippet", "messageId"],
      externalLinkSupport: false,
    };
  }

  async testConnection(): Promise<ConnectionTestResult> {
    try {
      await this.withClient(async (client) => {
        await client.openInbox();
      });
      return { status: "supported" };
    } catch (error) {
      const code = error instanceof ConnectorError ? error.code : "unavailable";
      if (code === "auth_failed") return { status: "authRequired", code };
      // A connection test has no cursor, and a cancelled test has no health result.
      if (code === "cancelled" || code === "cursor_invalid") {
        return { status: "unavailable", code: "unavailable" };
      }
      return { status: "unavailable", code };
    }
  }

  async closeOrCancel(): Promise<void> {
    this.cancellation.abort();
    this.cancellation = new AbortController();
  }

  /** Runs `work` with a new connection. It rejects only with a `ConnectorError`. */
  private async withClient<T>(work: (client: ReadOnlyImapClient) => Promise<T>): Promise<T> {
    const { accountId, maxConnections, limiter } = this.options;
    const { signal } = this.cancellation;
    try {
      return await limiter.run(
        accountId,
        maxConnections,
        () => this.runWithDeadline(work, signal),
        signal,
      );
    } catch (error) {
      if (signal.aborted) throw new ConnectorError("cancelled");
      if (error instanceof ConnectorError) throw error;
      throw new ConnectorError(toHealthCode(error));
    }
  }

  private async runWithDeadline<T>(
    work: (client: ReadOnlyImapClient) => Promise<T>,
    signal: AbortSignal,
  ): Promise<T> {
    const client = createReadOnlyImapClient(this.options);
    // The time limits of ImapFlow start again at each step. This one is for all steps together.
    let stop: (error: ConnectorError) => void = () => undefined;
    const stopped = new Promise<never>((_resolve, reject) => {
      stop = reject;
    });
    // The time can end before the first race starts.
    stopped.catch(() => undefined);
    const stopWith = (code: ConnectorErrorCode) => () => stop(new ConnectorError(code));
    const cancel = stopWith("cancelled");
    signal.addEventListener("abort", cancel, { once: true });
    const timer = setTimeout(stopWith("timeout"), this.options.timeoutMs ?? DEFAULT_TIMEOUT_MS);

    const run = async (): Promise<T> => {
      await client.connect();
      return await work(client);
    };
    try {
      const result = await Promise.race([run(), stopped]);
      // The result is complete, so an error or a slow answer to the sign-out is not important.
      await Promise.race([client.logout(), stopped]).catch(() => undefined);
      return result;
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", cancel);
      client.close();
    }
  }
}

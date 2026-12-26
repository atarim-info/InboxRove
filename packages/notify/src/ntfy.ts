import { request as httpRequest } from "node:http";
import { request as httpsRequest } from "node:https";
import type { LookupFunction } from "node:net";
import { alertText, type Alert, type Notifier } from "./alert.js";

/** The error text has no address and no token, because it can get into a log. */
export class NotifyError extends Error {
  override readonly name = "NotifyError";
}

export interface NtfyOptions {
  /** The address of the ntfy server, for example `https://ntfy.sh`. */
  readonly url: string;
  readonly topic: string;
  readonly token?: string | undefined;
  /** Decides if InboxRove may connect to the server. */
  readonly destinations: {
    checkHost(host: string): void;
    readonly lookup: LookupFunction;
  };
  readonly timeoutMs?: number;
}

const DEFAULT_TIMEOUT_MS = 10_000;

/** Sends alerts to one topic of an ntfy server. It does not follow a redirect. */
export class NtfyNotifier implements Notifier {
  readonly #options: NtfyOptions;
  readonly #address: URL;

  constructor(options: NtfyOptions) {
    this.#options = options;
    const base = options.url.replace(/\/*$/, "/");
    this.#address = new URL(encodeURIComponent(options.topic), base);
  }

  async send(alert: Alert): Promise<void> {
    const { destinations, token, timeoutMs = DEFAULT_TIMEOUT_MS } = this.#options;
    const body = alertText(alert);
    const { hostname, protocol } = this.#address;
    try {
      // An IPv6 address has brackets in a URL.
      destinations.checkHost(hostname.replace(/^\[(.*)\]$/, "$1"));
    } catch {
      throw new NotifyError("InboxRove may not connect to the alert server");
    }

    const request = protocol === "https:" ? httpsRequest : httpRequest;
    const status = await new Promise<number | undefined>((resolve, reject) => {
      const outgoing = request(
        this.#address,
        {
          method: "POST",
          lookup: destinations.lookup,
          // The limit is for the whole request, not only for a silent connection.
          signal: AbortSignal.timeout(timeoutMs),
          // A new connection each time, so that the address is checked each time.
          agent: false,
          headers: {
            "content-type": "text/plain; charset=utf-8",
            "content-length": Buffer.byteLength(body),
            title: "InboxRove",
            ...(token && { authorization: `Bearer ${token}` }),
          },
        },
        (response) => {
          response.destroy();
          resolve(response.statusCode);
        },
      );
      outgoing.on("error", () => reject(new NotifyError("The alert server gave no answer")));
      outgoing.end(body);
    });
    if (status === undefined || status < 200 || status > 299) {
      throw new NotifyError(`The alert server answered with the status ${status}`);
    }
  }
}

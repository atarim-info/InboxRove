import { ConnectorError, type HealthCode } from "@inboxrove/connector-contract";
import { ForbiddenCommandError } from "./command-policy.js";
import { DestinationError } from "./destination-policy.js";

/** The fields that ImapFlow and Node.js add to an error. */
interface ErrorDetails {
  readonly code?: unknown;
  readonly authenticationFailed?: unknown;
  /** The status of the refused command: NO or BAD. */
  readonly responseStatus?: unknown;
  /** The code in brackets at a sign-in, for example LIMIT. See RFC 5530. */
  readonly serverResponseCode?: unknown;
  /** Texts from the server. They can contain the address of the owner. */
  readonly responseText?: unknown;
  readonly response?: unknown;
  readonly reason?: unknown;
}

const RESPONSE_CODES: Readonly<Record<string, HealthCode>> = {
  LIMIT: "rate_limited",
  INUSE: "rate_limited",
  OVERQUOTA: "rate_limited",
  UNAVAILABLE: "unavailable",
  SERVERBUG: "unavailable",
  PRIVACYREQUIRED: "unsupported",
};

const RATE_LIMIT_TEXT =
  /too many (simultaneous |concurrent )?(connections|logins|requests)|rate limit|bandwidth limit|throttled/i;

const TIMEOUT_CODES = new Set([
  "CONNECT_TIMEOUT",
  "GREETING_TIMEOUT",
  "UPGRADE_TIMEOUT",
  "ETIMEOUT",
  "ETIMEDOUT",
]);
const DNS_CODE = /^(EAI_\w+|ENOTFOUND|ENODATA|ESERVFAIL)$/;
const TLS_CODE =
  /^(ERR_SSL_|ERR_TLS_|CERT_|CRL_|DEPTH_ZERO_|SELF_SIGNED_|UNABLE_TO_|HOSTNAME_MISMATCH|INVALID_|EPROTO$)/;

/** Makes the only error that leaves the connector. It has the wait time of a throttled server. */
export function toConnectorError(error: unknown): ConnectorError {
  if (error instanceof ConnectorError) return error;
  const wait: unknown = (error as { throttleReset?: unknown } | null)?.throttleReset;
  const retryAfterMs = typeof wait === "number" && wait > 0 ? wait : undefined;
  return new ConnectorError(toHealthCode(error), retryAfterMs ? { retryAfterMs } : {});
}

/**
 * Finds the health code for an error of the IMAP client. It returns only the code. The error
 * itself can have the address of the owner or a server text, so do not log it or keep it.
 */
export function toHealthCode(error: unknown): HealthCode {
  if (error instanceof DestinationError || error instanceof ForbiddenCommandError) {
    return "unsupported";
  }
  const details = (error ?? {}) as ErrorDetails;
  const code = String(details.code);
  if (code === "ETHROTTLE") return "rate_limited";
  const byResponse = RESPONSE_CODES[String(details.serverResponseCode)];
  if (byResponse) return byResponse;

  // Some providers refuse a sign-in for a limit, and give the reason only as text.
  const texts = [details.responseText, details.response, details.reason];
  if (texts.some((text) => typeof text === "string" && RATE_LIMIT_TEXT.test(text))) {
    return "rate_limited";
  }
  if (details.authenticationFailed === true) {
    // Without a status, ImapFlow found no sign-in method and did not send the password.
    return details.responseStatus === undefined ? "unsupported" : "auth_failed";
  }
  if (TIMEOUT_CODES.has(code)) return "timeout";
  if (DNS_CODE.test(code)) return "dns_failed";
  if (TLS_CODE.test(code)) return "tls_failed";
  return "unavailable";
}

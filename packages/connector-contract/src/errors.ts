/** Why an account does not work. The owner sees this code. */
export type HealthCode =
  | "auth_failed"
  | "tls_failed"
  | "dns_failed"
  | "timeout"
  | "rate_limited"
  | "unavailable"
  | "unsupported";

export type ConnectorErrorCode =
  | HealthCode
  /** The source does not accept the cursor any more. The caller must start a new baseline. */
  | "cursor_invalid"
  /** closeOrCancel() stopped the call. */
  | "cancelled";

/**
 * The only error that a connector throws on purpose. It has a fixed text, so that no address,
 * password or server reply gets into a log.
 */
export class ConnectorError extends Error {
  override readonly name = "ConnectorError";
  readonly code: ConnectorErrorCode;
  /** How long the provider asks to wait, if it gives a time. */
  readonly retryAfterMs: number | undefined;

  constructor(code: ConnectorErrorCode, { retryAfterMs }: { retryAfterMs?: number } = {}) {
    super(`The mail connector stopped: ${code}`);
    this.code = code;
    this.retryAfterMs = retryAfterMs;
  }
}

import type { HealthCode } from "./errors.js";
import type { MessageText } from "./message-text.js";

/** The largest number of rows (upserts and removals together) in one page. */
export const MAX_PAGE_ROWS = 100;

/** The largest length of each text field, in UTF-16 code units (`string.length`). */
export const FIELD_LIMITS = {
  from: 500,
  to: 1_000,
  subject: 500,
  snippet: 200,
  messageId: 500,
} as const;

export type AuthenticationMode = "password" | "oauth";

export type MetadataField =
  "from" | "to" | "subject" | "receivedAt" | "unread" | "snippet" | "messageId";

export interface ConnectorCapabilities {
  readonly authenticationModes: readonly AuthenticationMode[];
  /** The fields that this connector can fill. A field that is not here is never in a row. */
  readonly metadataFields: readonly MetadataField[];
  readonly externalLinkSupport: boolean;
}

export type ConnectionTestResult =
  | { readonly status: "supported" }
  | { readonly status: "authRequired"; readonly code: "auth_failed" }
  | { readonly status: "unavailable"; readonly code: Exclude<HealthCode, "auth_failed"> };

/** One Inbox message. It never has a full body, raw MIME data or an attachment. */
export interface MessageRow {
  /** Identifies the message in one source epoch. It is not the Message-ID header. */
  readonly sourceKey: string;
  readonly receivedAt: Date;
  /** True when the usual date was missing or invalid, and `receivedAt` has a replacement. */
  readonly dateIsFallback: boolean;
  readonly from: string;
  readonly to: string;
  readonly subject: string;
  readonly unread: boolean;
  readonly snippet?: string;
  /** For display only. Two messages can have the same value. */
  readonly messageId?: string;
  readonly externalUrl?: string;
}

/** Where one stored message is at the provider. */
export type MessageSource = Pick<MessageRow, "sourceKey"> & Pick<PageContent, "sourceEpoch">;

export interface BaselineWindow {
  readonly days: number;
}

/**
 * A new scan that has not read a page. `value` is opaque: only the connector can read it.
 * Treat it as sensitive, and do not write it to a log.
 */
export interface BaselineSession {
  readonly value: string;
  readonly sourceEpoch: string;
}

/** Where to read. The two strings are opaque and sensitive, like `BaselineSession.value`. */
export type PageRequest =
  | { readonly kind: "baseline"; readonly session: BaselineSession }
  | { readonly kind: "continuation"; readonly continuation: string }
  | { readonly kind: "cursor"; readonly cursor: string };

interface PageContent {
  /** New messages, and messages that can have a change. The caller writes over the old row. */
  readonly upserts: readonly MessageRow[];
  /** Source keys that are not in the Inbox window any more. */
  readonly removals: readonly string[];
  /** Source keys are valid only in one epoch, for example one IMAP UIDVALIDITY value. */
  readonly sourceEpoch: string;
}

/** A page has a continuation or a completed cursor, never both. */
export type SyncPage =
  | (PageContent & { readonly continuation: string; readonly completedCursor?: never })
  | (PageContent & {
      readonly completedCursor: string;
      readonly continuation?: never;
      /** True when the window has more messages than the cap, so older ones are missing. */
      readonly truncated: boolean;
    });

/**
 * Reads the Inbox of one account. The code that makes the connector gives it the settings
 * and the secret of that account. A connector must never change the mailbox.
 *
 * Each call that uses the network has a time limit. It rejects with a `ConnectorError`.
 */
export interface MailConnector {
  capabilities(): ConnectorCapabilities;

  /** Reports a connection problem as a result. It does not reject. */
  testConnection(): Promise<ConnectionTestResult>;

  /**
   * Records a start boundary first, and then finds the newest `cap` messages in the window.
   * The first pass after the baseline must find each message that arrived after the boundary.
   */
  beginBaseline(window: BaselineWindow, cap: number): Promise<BaselineSession>;

  /**
   * Reads one page. To repeat a request is safe. Another connector instance for the same
   * account can continue with a stored value.
   *
   * It rejects with `cursor_invalid` when the source epoch changed or the cursor is too old.
   */
  readPage(request: PageRequest): Promise<SyncPage>;

  /**
   * Reads the full text of one message, without attachments. Call it only when the owner opens the
   * message. It does not mark the message as read. It returns undefined if the message is not
   * there any more.
   */
  readText(message: MessageSource): Promise<MessageText | undefined>;

  /** Stops an active call and closes the connection. It never rejects. */
  closeOrCancel(): Promise<void>;
}

export type PresetTopic = "connection" | "connectionLimit" | "pollInterval" | "appPassword";

/** Where a value comes from. `checkedOn` is the date of the page copy that was read. */
export type Evidence =
  | { readonly status: "documented"; readonly source: string; readonly checkedOn: string }
  | { readonly status: "unverified"; readonly reason: string };

export interface ProviderPreset {
  readonly id: "gmail" | "aol" | "mailcom";
  readonly name: string;
  readonly host: string;
  readonly port: number;
  /** TLS from the first byte. STARTTLS is not supported. */
  readonly security: "tls";
  /** The most connections that InboxRove opens for one account at the same time. */
  readonly maxConnections: number;
  /** The limit of the provider for all mail programs together, or null if it is not known. */
  readonly providerConnectionLimit: number | null;
  readonly pollIntervalSeconds: number;
  /** An app password is a long random password that works for one app only. */
  readonly appPasswordSteps: readonly string[];
  readonly quirks: readonly string[];
  readonly evidence: Readonly<Record<PresetTopic, Evidence>>;
}

// One connection for the sync, and one for a connection test at the same time.
const MAX_CONNECTIONS = 2;
const POLL_INTERVAL_SECONDS = 300;

const OWN_POLL_INTERVAL: Evidence = {
  status: "unverified",
  reason: "The provider gives no interval. This is the default of InboxRove.",
};

// Keep docs/providers.md in agreement with these values.
export const PROVIDER_PRESETS: readonly ProviderPreset[] = [
  {
    id: "gmail",
    name: "Gmail",
    host: "imap.gmail.com",
    port: 993,
    security: "tls",
    maxConnections: MAX_CONNECTIONS,
    providerConnectionLimit: 15,
    pollIntervalSeconds: POLL_INTERVAL_SECONDS,
    appPasswordSteps: [
      "Turn on 2-Step Verification in your Google Account.",
      "Open myaccount.google.com/apppasswords.",
      "Create an app password with the name InboxRove.",
      "Copy the password. Google shows it only once.",
    ],
    quirks: [
      "Google deletes all app passwords when you change the password of the account.",
      "A work or school account, or an account with Advanced Protection, can have no app passwords.",
      "Gmail permits 2,500 MB of IMAP downloads each day. Above that, it can block the account for up to 24 hours.",
      "A session ends after about 24 hours.",
    ],
    evidence: {
      connection: {
        status: "documented",
        source: "https://developers.google.com/gmail/imap/?hl=en",
        checkedOn: "2026-12-26",
      },
      connectionLimit: {
        status: "documented",
        source: "https://support.google.com/mail/answer/7126229?hl=en",
        checkedOn: "2026-12-19",
      },
      pollInterval: OWN_POLL_INTERVAL,
      appPassword: {
        status: "documented",
        source: "https://support.google.com/accounts/answer/185833",
        checkedOn: "2026-11-09",
      },
    },
  },
  {
    id: "aol",
    name: "AOL",
    host: "imap.aol.com",
    port: 993,
    security: "tls",
    maxConnections: MAX_CONNECTIONS,
    providerConnectionLimit: null,
    pollIntervalSeconds: POLL_INTERVAL_SECONDS,
    appPasswordSteps: [
      "Open the security page of your AOL account.",
      "Create an app password with the name InboxRove.",
      "Copy the password.",
    ],
    quirks: [],
    evidence: {
      connection: {
        status: "unverified",
        reason: "The text of the AOL help page was not readable. Only other sites give the values.",
      },
      connectionLimit: { status: "unverified", reason: "No AOL document with a limit was found." },
      pollInterval: OWN_POLL_INTERVAL,
      appPassword: {
        status: "unverified",
        reason: "The text of the AOL help page was not readable.",
      },
    },
  },
  {
    id: "mailcom",
    name: "mail.com",
    host: "imap.mail.com",
    port: 993,
    security: "tls",
    maxConnections: MAX_CONNECTIONS,
    providerConnectionLimit: null,
    pollIntervalSeconds: POLL_INTERVAL_SECONDS,
    appPasswordSteps: [
      "In the mail.com settings, open POP3 & IMAP, and turn on the access.",
      "Turn on two-factor authentication.",
      "Open Security Options, then Manage application-specific passwords.",
      "Create a password with the name InboxRove.",
      "Copy the password. mail.com shows it only once.",
    ],
    quirks: [
      "mail.com says that IMAP is for Premium customers only. An account that already works with IMAP in another mail program is fine.",
      "IMAP is off by default. mail.com also turns it off when nobody uses it for a long time.",
    ],
    evidence: {
      connection: {
        status: "documented",
        source: "https://support.mail.com/pop-imap/imap/server.html",
        checkedOn: "2026-12-26",
      },
      connectionLimit: {
        status: "unverified",
        reason: "No mail.com document with a limit was found.",
      },
      pollInterval: OWN_POLL_INTERVAL,
      appPassword: {
        status: "documented",
        source: "https://support.mail.com/security/2fa/application-specific-passwords.html",
        checkedOn: "2026-12-26",
      },
    },
  },
];

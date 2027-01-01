import { readFileSync } from "node:fs";
import process from "node:process";
import { z } from "zod";
import { StartupConfigError } from "./errors.js";

const SECRET_FILE_KEYS = [
  "MONGO_URI",
  "SESSION_SECRET",
  "ACK_TOKEN_SECRET",
  "NTFY_TOKEN",
  "GMAIL_OAUTH_CLIENT_SECRET",
] as const;

// The exact text that a browser sends in the Origin header: scheme, host and port.
function isWebOrigin(value: string): boolean {
  return /^https?:/.test(value) && URL.canParse(value) && new URL(value).origin === value;
}

// The connector does the full check. Here, a value with a port or a path stops the start.
const HOST_PATTERN = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/i;
export const NETWORK_PATTERN = /^[0-9a-f.:]+\/\d{1,3}$/i;

/** Phones use the address of the BFF from everywhere, so it needs TLS. Only a test on this computer does not. */
function isPhoneAddress(value: string): boolean {
  if (!isWebOrigin(value)) return false;
  const { protocol, hostname } = new URL(value);
  return protocol === "https:" || ["localhost", "127.0.0.1"].includes(hostname);
}

/** Google sends the browser to this address. Without TLS, Google permits only this computer. */
function isGmailRedirect(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const { protocol, hostname, pathname, search, hash } = new URL(value);
  const isLocal = protocol === "http:" && ["localhost", "127.0.0.1"].includes(hostname);
  return (
    (protocol === "https:" || isLocal) &&
    pathname === "/api/accounts/oauth/gmail/callback" &&
    search + hash === ""
  );
}

/** A list with commas between the values. An empty text is an empty list. */
export const listMatching = (pattern: RegExp) =>
  z
    .string()
    .default("")
    .transform((value) => (value.trim() === "" ? [] : value.split(",").map((item) => item.trim())))
    .refine((items) => items.every((item) => pattern.test(item)));

const ConfigSchema = z
  .object({
    APP_ROLE: z.enum(["api", "worker"]).default("api"),
    NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
    LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
    HOST: z.string().trim().min(1).default("127.0.0.1"),
    PORT: z.coerce.number().int().min(1).max(65535).default(3000),
    ALLOWED_ORIGINS: z
      .string()
      .transform((value) => value.split(",").map((origin) => origin.trim()))
      .refine((origins) => origins.every(isWebOrigin))
      .optional(),
    MONGO_URI: z.string().trim().min(1),
    MONGO_DB_NAME: z.string().trim().min(1).default("inboxrove"),
    EXPECTED_SCHEMA_VERSION: z.coerce.number().int().positive().default(18),
    VAULT_KEY_FILE: z.string().trim().min(1),
    DELETION_LEDGER_FILE: z.string().trim().min(1).default("secrets/deletion-ledger.json"),
    SESSION_SECRET: z.string().trim().min(32),
    ACK_TOKEN_SECRET: z.string().trim().min(32),
    POLL_INTERVAL_SECONDS: z.coerce.number().int().min(60).default(300),
    IMAP_ALLOWED_HOSTS: listMatching(HOST_PATTERN),
    IMAP_ALLOWED_PRIVATE_NETWORKS: listMatching(NETWORK_PATTERN),
    WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(16).default(4),
    NTFY_URL: z.url({ protocol: /^https?$/ }).optional(),
    // The rule of ntfy for a topic name.
    NTFY_TOPIC: z
      .string()
      .regex(/^[\w-]{1,64}$/)
      .optional(),
    NEW_MAIL_ALERTS: z.enum(["on", "off"]).default("on"),
    STOPPED_ALERT_HOURS: z.coerce.number().min(0).max(720).default(2),
    STOPPED_ALERT_QUIET_HOURS: z.coerce.number().min(0).max(720).default(6),
    NTFY_ALLOWED_PRIVATE_NETWORKS: listMatching(NETWORK_PATTERN),
    NTFY_TOKEN: z.string().trim().min(1).optional(),
    GMAIL_OAUTH_CLIENT_ID: z.string().trim().min(1).optional(),
    GMAIL_OAUTH_CLIENT_SECRET: z.string().trim().min(1).optional(),
    GMAIL_OAUTH_REDIRECT_URI: z.string().refine(isGmailRedirect).optional(),
    PHONE_URL: z.string().refine(isPhoneAddress).optional(),
  })
  .superRefine((config, context) => {
    const refuse = (field: string) =>
      context.addIssue({ code: "custom", path: [field], message: "Not valid" });
    if (config.NTFY_URL && !config.NTFY_TOPIC) refuse("NTFY_TOPIC");
    if (config.NTFY_TOPIC && !config.NTFY_URL) refuse("NTFY_URL");
    const google = [
      "GMAIL_OAUTH_CLIENT_ID",
      "GMAIL_OAUTH_CLIENT_SECRET",
      "GMAIL_OAUTH_REDIRECT_URI",
    ] as const;
    const missing = google.filter((name) => !config[name]);
    if (missing.length < google.length) missing.forEach(refuse);
    // Without TLS, other computers on the way can read the token. So only in an own network.
    const isPlain = config.NTFY_URL?.startsWith("http:");
    if (isPlain && config.NTFY_ALLOWED_PRIVATE_NETWORKS.length === 0) refuse("NTFY_URL");
  })
  .transform((config) => ({
    ...config,
    ALLOWED_ORIGINS: config.ALLOWED_ORIGINS ?? [
      // URL removes the default port 80, as a browser does.
      new URL(`http://localhost:${config.PORT}`).origin,
      new URL(`http://127.0.0.1:${config.PORT}`).origin,
    ],
  }));

export type AppConfig = z.infer<typeof ConfigSchema>;

function readSecretFile(filePath: string, keyName: string): string {
  try {
    const value = readFileSync(filePath, "utf8").trim();
    if (!value) {
      throw new StartupConfigError(
        "SECRET_FILE_ERROR",
        `Secret file for ${keyName} is empty: ${filePath}`,
      );
    }
    return value;
  } catch (err) {
    if (err instanceof StartupConfigError) {
      throw err;
    }
    throw new StartupConfigError(
      "SECRET_FILE_ERROR",
      `Cannot read secret file for ${keyName}: ${filePath}`,
    );
  }
}

export function resolveEnvWithSecretFiles(
  rawEnv: Readonly<Record<string, string | undefined>>,
): Record<string, string | undefined> {
  const resolved: Record<string, string | undefined> = { ...rawEnv };

  for (const key of SECRET_FILE_KEYS) {
    const fileKey = `${key}_FILE`;
    const filePath = resolved[fileKey];
    if (filePath && filePath.trim().length > 0 && !resolved[key]) {
      resolved[key] = readSecretFile(filePath.trim(), key);
    }
  }

  return resolved;
}

export function loadConfig(
  rawEnv: Readonly<Record<string, string | undefined>> = process.env,
): AppConfig {
  const resolved = resolveEnvWithSecretFiles(rawEnv);
  const parsed = ConfigSchema.safeParse(resolved);

  if (!parsed.success) {
    const fields = parsed.error.issues.map((issue) => issue.path.join(".") || "root").join(", ");
    throw new StartupConfigError(
      "CONFIG_VALIDATION_ERROR",
      `Invalid configuration for field(s): ${fields}`,
    );
  }

  return parsed.data;
}

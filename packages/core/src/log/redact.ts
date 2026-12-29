const REDACTED = "[REDACTED]";

export const SENSITIVE_LOG_KEYS = new Set([
  "password",
  "apppassword",
  "pass",
  "secret",
  "token",
  "accesstoken",
  "refreshtoken",
  "authorization",
  "cookie",
  "setcookie",
  "cursor",
  "continuation",
  "opaquecursor",
  "subject",
  "address",
  "email",
  "from",
  "to",
  "cc",
  "bcc",
  "recipient",
  "recipients",
  "sender",
  "rawheaders",
  "headers",
  "snippet",
  "text",
  "body",
  "fullbody",
]);

const OAUTH_QUERY_RE =
  /([?&](?:code|state|access_token|refresh_token|id_token|client_secret)=)([^&\s]+)/gi;
const BEARER_RE = /(Bearer\s+)[A-Za-z0-9._\-+/=]+/gi;
const EMAIL_RE = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;

export function redactString(input: string): string {
  return input
    .replace(OAUTH_QUERY_RE, `$1${REDACTED}`)
    .replace(BEARER_RE, `$1${REDACTED}`)
    .replace(EMAIL_RE, REDACTED);
}

export function redactLogValue(value: unknown, seen = new WeakSet<object>()): unknown {
  if (typeof value === "string") {
    return redactString(value);
  }
  if (value === null || typeof value !== "object") {
    return value;
  }
  if (seen.has(value)) {
    return "[Circular]";
  }
  seen.add(value);

  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactString(value.message),
    };
  }

  if (Array.isArray(value)) {
    return value.map((item) => redactLogValue(item, seen));
  }

  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value)) {
    const normalized = key.toLowerCase().replace(/[_-]/g, "");
    if (SENSITIVE_LOG_KEYS.has(normalized)) {
      out[key] = REDACTED;
    } else {
      out[key] = redactLogValue(val, seen);
    }
  }
  return out;
}

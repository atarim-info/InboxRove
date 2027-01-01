import { ApiRequestError, type ApiErrorCode } from "./request.js";

const TEXTS: Partial<Record<ApiErrorCode, string>> = {
  invalid_credentials: "The password is not correct.",
  csrf_rejected:
    "The server refused the address of this page. Add the address to ALLOWED_ORIGINS on the server.",
  invalid_request: "The server refused these values. Check them, then try again.",
  host_not_allowed:
    "InboxRove may not connect to this mail server. Add the server to IMAP_ALLOWED_HOSTS, then try again.",
  google_not_configured:
    "InboxRove is not registered at Google. Do the steps in docs/runbook/google-sign-in.md first.",
  phone_not_configured:
    "InboxRove has no address for phones. Set PHONE_URL on the server first. See docs/api/devices.md.",
  not_found: "This account or message does not exist any more.",
  stale_generation: "The account changed in the meantime. Look at its new state, then try again.",
  rate_limited: "There were too many attempts. Wait one minute, then try again.",
  service_unavailable: "The server is not available now. Try again later.",
  network_error: "The server does not answer. Check that it runs and that you are online.",
  invalid_response: "The answer is not from InboxRove. Check the server and the proxy.",
};

/** Text for the owner. It never shows text from the server. */
export function errorText(error: unknown): string {
  const text = error instanceof ApiRequestError ? TEXTS[error.code] : undefined;
  return text ?? "Something went wrong. Try again.";
}

import { ApiRequestError, type ApiErrorCode } from "./client.js";

const TEXTS: Partial<Record<ApiErrorCode, string>> = {
  invalid_credentials: "The password is not correct.",
  csrf_rejected:
    "The server refused the address of this page. Add the address to ALLOWED_ORIGINS on the server.",
  not_found: "This server does not have this function yet.",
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

import type { MessageText } from "@inboxrove/api-types";
import { errorText } from "./error-text.js";
import type { ApiClient } from "./request.js";

/** The owner can go through the list fast. Read only a message that stays open. */
export const OPEN_DELAY_MS = 400;
const POLL_MS = 1_000;
/** The worker reads a text in some seconds. After this time, it probably does not run. */
export const GIVE_UP_MS = 60_000;

const PROBLEMS: Record<NonNullable<MessageText["problem"]>, string> = {
  account_not_active: "InboxRove does not read this account now. Look at the page Accounts.",
  message_missing: "The message is not in the Inbox at the provider any more.",
  auth_failed: "The provider refused the sign-in. Look at the page Accounts.",
  tls_failed: "The secure connection to the mail server failed.",
  dns_failed: "The mail server was not found.",
  timeout: "The mail server did not answer in time.",
  rate_limited: "The provider asked InboxRove to wait. Try again later.",
  unavailable: "The mail server does not work now.",
  unsupported: "The mail server refused the request.",
};
const SLOW = "The text did not arrive. Check that the InboxRove worker runs.";

export type TextState =
  | { readonly status: "loading" }
  | ({ readonly status: "ready"; readonly text: string } & Pick<MessageText, "isCut" | "links">)
  | { readonly status: "failed"; readonly reason: string };

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(signal.reason as Error);
    });
  });

async function askForText(api: ApiClient, id: string, signal: AbortSignal): Promise<TextState> {
  await sleep(OPEN_DELAY_MS, signal);
  const giveUpAt = Date.now() + GIVE_UP_MS;
  let answer = await api.request("requestMessageText", { params: { id }, signal });
  while (answer.status === "loading") {
    if (Date.now() >= giveUpAt) return { status: "failed", reason: SLOW };
    await sleep(POLL_MS, signal);
    answer = await api.request("getMessageText", { params: { id }, signal });
  }
  if (answer.status === "ready") {
    return { status: "ready", text: answer.text ?? "", isCut: answer.isCut, links: answer.links };
  }
  return { status: "failed", reason: PROBLEMS[answer.problem ?? "unavailable"] };
}

/** Asks for the full text of the open message. Only `signal` can make it fail. */
export async function loadText(
  api: ApiClient,
  id: string,
  signal: AbortSignal,
): Promise<TextState> {
  try {
    return await askForText(api, id, signal);
  } catch (error) {
    if (signal.aborted) throw error;
    return { status: "failed", reason: errorText(error) };
  }
}

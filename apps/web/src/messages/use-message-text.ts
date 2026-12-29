import type { MessageText } from "@inboxrove/api-types";
import { useCallback, useEffect, useState } from "react";
import type { ApiClient } from "../api/client.js";
import { errorText } from "../api/error-text.js";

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

const LOADING: TextState = { status: "loading" };

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(signal.reason as Error);
    });
  });

async function loadText(api: ApiClient, id: string, signal: AbortSignal): Promise<TextState> {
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

/** Asks for the full text of the open message. The text is only in the memory of this page. */
export function useMessageText(api: ApiClient, id: string) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ readonly key: string; readonly state: TextState }>();
  const key = `${id} ${attempt}`;
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    loadText(api, id, signal)
      .catch((error: unknown): TextState => ({ status: "failed", reason: errorText(error) }))
      .then((state) => {
        if (!signal.aborted) setResult({ key, state });
      });
    return () => controller.abort();
  }, [api, id, key]);
  const retry = useCallback(() => setAttempt((count) => count + 1), []);
  // The result of another message must never be below this header.
  return { state: result?.key === key ? result.state : LOADING, retry };
}

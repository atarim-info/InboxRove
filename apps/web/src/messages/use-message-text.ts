import { loadText, type ApiClient, type TextState } from "@inboxrove/client";
import { useCallback, useEffect, useState } from "react";

const LOADING: TextState = { status: "loading" };

/** Asks for the full text of the open message. The text is only in the memory of this page. */
export function useMessageText(api: ApiClient, id: string) {
  const [attempt, setAttempt] = useState(0);
  const [result, setResult] = useState<{ readonly key: string; readonly state: TextState }>();
  const key = `${id} ${attempt}`;
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    loadText(api, id, signal).then(
      (state) => {
        if (!signal.aborted) setResult({ key, state });
      },
      // Only a message that is not open any more comes here.
      () => undefined,
    );
    return () => controller.abort();
  }, [api, id, key]);
  const retry = useCallback(() => setAttempt((count) => count + 1), []);
  // The result of another message must never be below this header.
  return { state: result?.key === key ? result.state : LOADING, retry };
}

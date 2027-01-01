import { type ApiClient, ApiRequestError } from "@inboxrove/client";
import { useCallback, useEffect, useMemo, useState } from "react";
import { createApiClient } from "../api/client.js";

export type SessionState =
  | { readonly status: "loading" | "signed-out" | "signed-in" }
  | { readonly status: "failed"; readonly error: unknown };

export interface SessionControl {
  readonly api: ApiClient;
  readonly state: SessionState;
  readonly signIn: (password: string) => Promise<void>;
  readonly signOut: () => Promise<void>;
  /** Asks the server again if there is a session. */
  readonly check: () => void;
}

const isSessionEnded = (error: unknown): boolean =>
  error instanceof ApiRequestError && error.code === "unauthenticated";

export function useSession(fetchFunction: typeof fetch): SessionControl {
  const [state, setState] = useState<SessionState>({ status: "loading" });
  const api = useMemo(
    () =>
      createApiClient({
        fetch: fetchFunction,
        onUnauthenticated: () => setState({ status: "signed-out" }),
      }),
    [fetchFunction],
  );

  const check = useCallback(() => {
    setState({ status: "loading" });
    api.request("getSession").then(
      () => setState({ status: "signed-in" }),
      (error: unknown) => {
        if (!isSessionEnded(error)) setState({ status: "failed", error });
      },
    );
  }, [api]);
  useEffect(check, [check]);

  const signIn = useCallback(
    async (password: string) => {
      await api.request("login", { body: { password } });
      setState({ status: "signed-in" });
    },
    [api],
  );
  const signOut = useCallback(async () => {
    try {
      await api.request("logout");
    } catch (error) {
      if (!isSessionEnded(error)) throw error;
    }
    setState({ status: "signed-out" });
  }, [api]);

  return { api, state, signIn, signOut, check };
}

import { startVisibleRefresh, type VisiblePage, type VisibleRefresh } from "@inboxrove/client";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";

/** Like `document` in a browser: the app refreshes only while the owner sees it. */
function appAsPage(): VisiblePage {
  const subscriptions = new Map<() => void, { remove(): void }>();
  return {
    get visibilityState() {
      return AppState.currentState === "active" ? "visible" : "hidden";
    },
    addEventListener: (_type, listener) => {
      subscriptions.set(listener, AppState.addEventListener("change", listener));
    },
    removeEventListener: (_type, listener) => subscriptions.get(listener)?.remove(),
  };
}

/** Loads data and keeps it fresh while the app is open. `load` must not change on each render. */
export function useRefresh<T>(load: (signal: AbortSignal) => Promise<T>) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [version, setVersion] = useState(0);
  const timer = useRef<VisibleRefresh | null>(null);

  useEffect(() => {
    const refresh = startVisibleRefresh(async (signal) => {
      setIsRefreshing(true);
      try {
        const next = await load(signal);
        if (signal.aborted) return;
        setData(next);
        setError(null);
      } catch (err) {
        if (!signal.aborted) setError(err);
      } finally {
        if (!signal.aborted) setIsRefreshing(false);
      }
    }, appAsPage());
    timer.current = refresh;
    return refresh.stop;
  }, [load, version]);

  const refreshNow = useCallback(() => timer.current?.refreshNow(), []);
  const reload = useCallback(() => setVersion((value) => value + 1), []);
  return { data, error, isRefreshing, refreshNow, reload };
}

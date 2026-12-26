import { useCallback, useEffect, useRef, useState } from "react";
import { startVisibleRefresh, type VisibleRefresh } from "./visible-refresh.js";

export interface RefreshedData<T> {
  /** The last good answer. It stays when a later refresh fails. */
  readonly data: T | null;
  readonly error: unknown;
  readonly isRefreshing: boolean;
  /** Refreshes now, unless a refresh runs already. */
  readonly refreshNow: () => void;
  /** Cancels a running refresh and starts a new one. Use it after a change of the data. */
  readonly reload: () => void;
}

/** Loads data and keeps it fresh while the tab is visible. `load` must not change on each render. */
export function useVisibleRefresh<T>(load: (signal: AbortSignal) => Promise<T>): RefreshedData<T> {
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
    }, document);
    timer.current = refresh;
    return refresh.stop;
  }, [load, version]);

  const refreshNow = useCallback(() => timer.current?.refreshNow(), []);
  const reload = useCallback(() => setVersion((value) => value + 1), []);
  return { data, error, isRefreshing, refreshNow, reload };
}

import { useCallback, useEffect, useRef, useState } from "react";
import { startVisibleRefresh, type VisibleRefresh } from "./visible-refresh.js";

export interface RefreshedData<T> {
  /** The last good answer. It stays when a later refresh fails. */
  readonly data: T | null;
  readonly error: unknown;
  readonly isRefreshing: boolean;
  readonly refreshNow: () => void;
}

/** Loads data and keeps it fresh while the tab is visible. `load` must not change on each render. */
export function useVisibleRefresh<T>(load: (signal: AbortSignal) => Promise<T>): RefreshedData<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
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
  }, [load]);

  const refreshNow = useCallback(() => timer.current?.refreshNow(), []);
  return { data, error, isRefreshing, refreshNow };
}

export const REFRESH_INTERVAL_MS = 30_000;

/** The part of `document` that this needs. The phone app has its own one. */
export interface VisiblePage {
  readonly visibilityState: string;
  addEventListener(type: "visibilitychange", listener: () => void): void;
  removeEventListener(type: "visibilitychange", listener: () => void): void;
}

export interface VisibleRefresh {
  /** Refreshes now, unless a refresh runs already. */
  readonly refreshNow: () => void;
  readonly stop: () => void;
}

/**
 * Refreshes at once and then every 30 seconds, but only while the tab is visible. When the tab
 * becomes visible again, it refreshes as soon as the last refresh is 30 seconds old.
 */
export function startVisibleRefresh(
  refresh: (signal: AbortSignal) => Promise<void>,
  page: VisiblePage,
): VisibleRefresh {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  let nextAt = 0;
  let isRunning = false;

  const schedule = (): void => {
    clearTimeout(timer);
    if (isRunning || controller.signal.aborted || page.visibilityState !== "visible") return;
    const delay = nextAt - Date.now();
    if (delay <= 0) {
      refreshNow();
    } else {
      timer = setTimeout(refreshNow, delay);
    }
  };

  const refreshNow = (): void => {
    if (isRunning || controller.signal.aborted) return;
    clearTimeout(timer);
    isRunning = true;
    const finish = (): void => {
      isRunning = false;
      // Counted from the end, so that a slow server always gets a pause.
      nextAt = Date.now() + REFRESH_INTERVAL_MS;
      schedule();
    };
    // The function that refreshes shows its own errors. The timer continues in both cases.
    refresh(controller.signal).then(finish, finish);
  };

  page.addEventListener("visibilitychange", schedule);
  schedule();

  return {
    refreshNow,
    stop: () => {
      controller.abort();
      clearTimeout(timer);
      page.removeEventListener("visibilitychange", schedule);
    },
  };
}

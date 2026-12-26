import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { REFRESH_INTERVAL_MS, startVisibleRefresh } from "../src/refresh/visible-refresh.js";

class FakePage extends EventTarget {
  visibilityState: DocumentVisibilityState = "visible";

  show(state: DocumentVisibilityState): void {
    this.visibilityState = state;
    this.dispatchEvent(new Event("visibilitychange"));
  }
}

let page: FakePage;
let refresh: ReturnType<typeof vi.fn<(signal: AbortSignal) => Promise<void>>>;

beforeEach(() => {
  vi.useFakeTimers();
  page = new FakePage();
  refresh = vi.fn(async () => undefined);
});
afterEach(() => vi.useRealTimers());

describe("startVisibleRefresh", () => {
  it("refreshes at once and then every 30 seconds", async () => {
    expect(REFRESH_INTERVAL_MS).toBe(30_000);
    startVisibleRefresh(refresh, page);
    expect(refresh).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(29_999);
    expect(refresh).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(refresh).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(refresh).toHaveBeenCalledTimes(4);
  });

  it("does not refresh while the tab is hidden", async () => {
    startVisibleRefresh(refresh, page);
    await vi.advanceTimersByTimeAsync(0);
    page.show("hidden");
    await vi.advanceTimersByTimeAsync(300_000);

    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("does not refresh in a tab that opens hidden", async () => {
    page.visibilityState = "hidden";
    startVisibleRefresh(refresh, page);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(refresh).not.toHaveBeenCalled();

    page.show("visible");
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("refreshes at once when the tab is visible again after a long time", async () => {
    startVisibleRefresh(refresh, page);
    await vi.advanceTimersByTimeAsync(0);
    page.show("hidden");
    await vi.advanceTimersByTimeAsync(40_000);
    page.show("visible");

    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("keeps the 30 seconds when the user changes tabs quickly", async () => {
    startVisibleRefresh(refresh, page);
    await vi.advanceTimersByTimeAsync(10_000);
    page.show("hidden");
    page.show("visible");
    page.show("hidden");
    page.show("visible");
    expect(refresh).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(19_999);
    expect(refresh).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("does not start a second refresh while the first one runs", async () => {
    let finish = (): void => undefined;
    refresh.mockImplementationOnce(() => new Promise((resolve) => (finish = () => resolve())));
    const { refreshNow } = startVisibleRefresh(refresh, page);
    refreshNow();
    await vi.advanceTimersByTimeAsync(90_000);
    expect(refresh).toHaveBeenCalledTimes(1);

    finish();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("continues after a refresh that failed", async () => {
    refresh.mockRejectedValueOnce(new Error("failed"));
    startVisibleRefresh(refresh, page);
    await vi.advanceTimersByTimeAsync(30_000);

    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("starts the 30 seconds again after a refresh by hand", async () => {
    const { refreshNow } = startVisibleRefresh(refresh, page);
    await vi.advanceTimersByTimeAsync(20_000);
    refreshNow();
    expect(refresh).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(29_999);
    expect(refresh).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1);
    expect(refresh).toHaveBeenCalledTimes(3);
  });

  it("cancels the request and stops the timer at the end", async () => {
    refresh.mockImplementationOnce(() => new Promise(() => undefined));
    const { stop } = startVisibleRefresh(refresh, page);
    stop();
    expect(refresh.mock.calls[0]?.[0].aborted).toBe(true);

    page.show("hidden");
    page.show("visible");
    await vi.advanceTimersByTimeAsync(90_000);
    expect(refresh).toHaveBeenCalledTimes(1);
  });
});

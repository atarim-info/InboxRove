interface AccountQueue {
  open: number;
  readonly waiting: (() => void)[];
}

/**
 * Limits the open connections of each account. Mail providers block an account that opens too
 * many. Use one limiter for the whole process, and run the work of each connection in `run()`.
 */
export class ConnectionLimiter {
  private readonly accounts = new Map<string, AccountQueue>();

  /** Waits for a free connection, then runs `work`. The connection must be closed at its end. */
  async run<T>(
    accountId: string,
    maxConnections: number,
    work: () => Promise<T>,
    signal?: AbortSignal,
  ): Promise<T> {
    if (!Number.isInteger(maxConnections) || maxConnections < 1) {
      throw new RangeError("maxConnections must be a whole number of 1 or more");
    }
    signal?.throwIfAborted();
    const queue = this.accounts.get(accountId) ?? { open: 0, waiting: [] };
    this.accounts.set(accountId, queue);

    if (queue.open < maxConnections) {
      queue.open += 1;
    } else {
      await this.waitForTurn(queue, signal);
    }
    try {
      return await work();
    } finally {
      const next = queue.waiting.shift();
      if (next) {
        // The next caller takes this place, so `open` does not change.
        next();
      } else {
        queue.open -= 1;
        if (queue.open === 0) this.accounts.delete(accountId);
      }
    }
  }

  private waitForTurn(queue: AccountQueue, signal: AbortSignal | undefined): Promise<void> {
    return new Promise((resolve, reject) => {
      const cancel = (): void => {
        queue.waiting.splice(queue.waiting.indexOf(start), 1);
        reject(signal?.reason as Error);
      };
      const start = (): void => {
        signal?.removeEventListener("abort", cancel);
        resolve();
      };
      queue.waiting.push(start);
      signal?.addEventListener("abort", cancel, { once: true });
    });
  }
}

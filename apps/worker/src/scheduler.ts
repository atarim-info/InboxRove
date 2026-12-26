import type { AccountLease } from "@inboxrove/db";
import type { Clock } from "./clock.js";

/** The lease functions of `@inboxrove/db`, for one database. */
export interface LeaseStore {
  claim(now: Date): Promise<AccountLease | null>;
  /** Returns the new expiry time, or null if another worker has the account. */
  renew(lease: AccountLease, now: Date): Promise<Date | null>;
  release(lease: AccountLease, nextDueAt: Date): Promise<void>;
}

/**
 * Syncs one account. It must end soon after the signal is aborted. It can return the next due
 * time. Without it, the scheduler uses the normal interval.
 */
export type AccountJob = (
  lease: AccountLease,
  signal: AbortSignal,
) => Promise<{ readonly nextDueAt: Date } | undefined>;

export interface SchedulerOptions {
  readonly leases: LeaseStore;
  readonly runJob: AccountJob;
  readonly clock: Clock;
  /** The most jobs at the same time in this process. */
  readonly concurrency: number;
  readonly pollIntervalMs: number;
  /** Returns a number from 0 to 1, without 1. */
  readonly random?: () => number;
  readonly onError: (stage: "claim" | "renew" | "job" | "release", error: unknown) => void;
}

const RENEW_INTERVAL_MS = 30_000;
/** Stop a job this long before its lease expires, so that two workers never overlap. */
const EXPIRY_MARGIN_MS = 10_000;
/** How often the scheduler looks for due accounts. */
const CLAIM_INTERVAL_MS = 5_000;
/** The start times move by up to 10 percent, so that not all accounts start together. */
const JITTER = 0.1;

/** Claims due accounts, and runs one job for each of them. */
export class Scheduler {
  private readonly jobs = new Set<Promise<void>>();
  private readonly stopping = new AbortController();
  private wake = new AbortController();
  private loop: Promise<void> | undefined;

  constructor(private readonly options: SchedulerOptions) {}

  start(): void {
    this.loop ??= this.run();
  }

  /** Stops all jobs and waits for their end. Their accounts stay due for the next worker. */
  async stop(): Promise<void> {
    this.stopping.abort();
    this.wake.abort();
    await this.loop;
    await Promise.all(this.jobs);
  }

  private async run(): Promise<void> {
    const { clock, concurrency } = this.options;
    while (!this.stopping.signal.aborted) {
      this.wake = new AbortController();
      while (this.jobs.size < concurrency && !this.stopping.signal.aborted) {
        const lease = await this.claim();
        if (!lease) break;
        const job = this.runLeased(lease).finally(() => {
          this.jobs.delete(job);
          // A place is free, so look for the next account now.
          this.wake.abort();
        });
        this.jobs.add(job);
      }
      if (this.stopping.signal.aborted) return;
      await clock.sleep(CLAIM_INTERVAL_MS, this.wake.signal);
    }
  }

  private async claim(): Promise<AccountLease | null> {
    try {
      return await this.options.leases.claim(this.options.clock.now());
    } catch (error) {
      this.options.onError("claim", error);
      return null;
    }
  }

  private async runLeased(lease: AccountLease): Promise<void> {
    const { clock, leases, runJob, onError } = this.options;
    const startedAt = clock.now();
    const leaseLost = new AbortController();
    const jobEnded = new AbortController();
    const renewal = this.keepLease(lease, jobEnded.signal, leaseLost);
    let nextDueAt: Date | undefined;
    try {
      const signal = AbortSignal.any([this.stopping.signal, leaseLost.signal]);
      nextDueAt = (await runJob(lease, signal))?.nextDueAt;
    } catch (error) {
      if (!this.stopping.signal.aborted && !leaseLost.signal.aborted) onError("job", error);
    }
    jobEnded.abort();
    await renewal;
    if (leaseLost.signal.aborted) return;
    // After a stop, the same due time lets the next worker start at once.
    if (this.stopping.signal.aborted) nextDueAt ??= lease.dueAt;
    try {
      await leases.release(lease, nextDueAt ?? this.nextRegularStart(startedAt));
    } catch (error) {
      // The lease expires by itself, and then the account is due again.
      onError("release", error);
    }
  }

  /** Renews the lease until the job ends. It aborts `leaseLost` when the lease is not safe. */
  private async keepLease(
    lease: AccountLease,
    jobEnded: AbortSignal,
    leaseLost: AbortController,
  ): Promise<void> {
    const { clock, leases, onError } = this.options;
    let safeUntil = lease.expiresAt.getTime() - EXPIRY_MARGIN_MS;
    for (;;) {
      const remaining = safeUntil - clock.now().getTime();
      await clock.sleep(Math.max(0, Math.min(RENEW_INTERVAL_MS, remaining)), jobEnded);
      if (jobEnded.aborted) return;
      if (clock.now().getTime() >= safeUntil) return leaseLost.abort();
      try {
        // The database can also give no answer at all. Do not wait past the safe time.
        const expiresAt = await Promise.race([
          leases.renew(lease, clock.now()),
          clock.sleep(safeUntil - clock.now().getTime(), jobEnded).then(() => null),
        ]);
        if (jobEnded.aborted) return;
        if (!expiresAt) return leaseLost.abort();
        safeUntil = expiresAt.getTime() - EXPIRY_MARGIN_MS;
      } catch (error) {
        // Try again until the lease is near its end.
        onError("renew", error);
      }
    }
  }

  private nextRegularStart(startedAt: Date): Date {
    const { pollIntervalMs, random = Math.random } = this.options;
    const factor = 1 - JITTER + 2 * JITTER * random();
    return new Date(startedAt.getTime() + pollIntervalMs * factor);
  }
}

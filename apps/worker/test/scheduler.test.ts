import type { AccountLease } from "@inboxrove/db";
import { beforeEach, describe, expect, it } from "vitest";
import {
  Scheduler,
  type AccountJob,
  type LeaseStore,
  type SchedulerOptions,
} from "../src/scheduler.js";
import { FakeClock, settle } from "./fake-clock.js";

const SECOND = 1_000;
const MINUTE = 60 * SECOND;
const LEASE_MS = 120 * SECOND;

interface FakeAccount {
  dueAt: number;
  leaseId: string | null;
  expiresAt: number;
}

/** Follows the same rules as the lease functions of the database, but in memory. */
class FakeLeaseStore implements LeaseStore {
  readonly accounts = new Map<string, FakeAccount>();
  readonly renewals: string[] = [];
  isDown = false;
  private leaseCount = 0;

  constructor(count: number, dueAt: Date) {
    for (let index = 0; index < count; index += 1) {
      this.accounts.set(`account-${index}`, {
        dueAt: dueAt.getTime(),
        leaseId: null,
        expiresAt: 0,
      });
    }
  }

  private check(): void {
    if (this.isDown) throw new Error("The database is not available");
  }

  async claim(now: Date): Promise<AccountLease | null> {
    this.check();
    const time = now.getTime();
    const [due] = [...this.accounts]
      .filter(
        ([, { dueAt, leaseId, expiresAt }]) => dueAt <= time && (!leaseId || expiresAt <= time),
      )
      .sort(([, a], [, b]) => a.dueAt - b.dueAt);
    if (!due) return null;
    const [accountId, account] = due;
    this.leaseCount += 1;
    account.leaseId = `lease-${this.leaseCount}`;
    account.expiresAt = time + LEASE_MS;
    return {
      accountId,
      ownerId: "owner",
      connectorKind: "imap",
      generation: 1,
      leaseId: account.leaseId,
      dueAt: new Date(account.dueAt),
      expiresAt: new Date(account.expiresAt),
    };
  }

  async renew(lease: AccountLease, now: Date): Promise<Date | null> {
    this.check();
    this.renewals.push(lease.accountId);
    const account = this.accounts.get(lease.accountId);
    if (account?.leaseId !== lease.leaseId || account.expiresAt <= now.getTime()) return null;
    account.expiresAt = now.getTime() + LEASE_MS;
    return new Date(account.expiresAt);
  }

  async release(lease: AccountLease, nextDueAt: Date): Promise<void> {
    this.check();
    const account = this.accounts.get(lease.accountId);
    if (account?.leaseId !== lease.leaseId) return;
    account.leaseId = null;
    if (account.dueAt === lease.dueAt.getTime()) account.dueAt = nextDueAt.getTime();
  }
}

/** Records which jobs run at the same time. */
class JobRecorder {
  readonly runs: { accountId: string; startedAt: number; aborted: boolean }[] = [];
  readonly active = new Set<string>();
  highest = 0;
  overlaps = 0;

  constructor(
    private readonly clock: FakeClock,
    private readonly duration: (accountId: string) => number,
  ) {}

  readonly run: AccountJob = async ({ accountId }, signal) => {
    const record = { accountId, startedAt: this.clock.now().getTime(), aborted: false };
    this.runs.push(record);
    if (this.active.has(accountId)) this.overlaps += 1;
    this.active.add(accountId);
    this.highest = Math.max(this.highest, this.active.size);
    await this.clock.sleep(this.duration(accountId), signal);
    record.aborted = signal.aborted;
    this.active.delete(accountId);
    return undefined;
  };
}

let clock: FakeClock;
let errors: string[];

beforeEach(() => {
  clock = new FakeClock();
  errors = [];
});

const schedulerFor = (
  leases: LeaseStore,
  runJob: AccountJob,
  options: Partial<SchedulerOptions> = {},
) =>
  new Scheduler({
    leases,
    runJob,
    clock,
    concurrency: 4,
    pollIntervalMs: 5 * MINUTE,
    random: () => 0.5,
    onError: (stage) => errors.push(stage),
    ...options,
  });

describe("Scheduler", () => {
  it("runs 25 accounts within one interval, with 4 at most and no overlap", async () => {
    const store = new FakeLeaseStore(25, clock.now());
    const jobs = new JobRecorder(clock, () => 20 * SECOND);
    let seed = 1;
    const random = (): number => (seed = (seed * 16_807) % 2_147_483_647) / 2_147_483_647;
    const scheduler = schedulerFor(store, jobs.run, { random });
    scheduler.start();

    await clock.advance(5 * MINUTE);
    expect(new Set(jobs.runs.map(({ accountId }) => accountId)).size).toBe(25);
    await clock.advance(55 * MINUTE);

    expect(jobs.highest).toBe(4);
    expect(jobs.overlaps).toBe(0);
    for (const accountId of store.accounts.keys()) {
      const starts = jobs.runs.filter((run) => run.accountId === accountId);
      expect(starts.length).toBeGreaterThanOrEqual(10);
      expect(starts.length).toBeLessThanOrEqual(14);
    }
    await scheduler.stop();
    expect(errors).toEqual([]);
  });

  it("does not run an account two times when two schedulers work together", async () => {
    const store = new FakeLeaseStore(10, clock.now());
    const jobs = new JobRecorder(clock, () => 150 * SECOND);
    const schedulers = [schedulerFor(store, jobs.run), schedulerFor(store, jobs.run)];
    for (const scheduler of schedulers) scheduler.start();
    await clock.advance(30 * MINUTE);

    expect(jobs.overlaps).toBe(0);
    expect(jobs.highest).toBe(8);
    await Promise.all(schedulers.map((scheduler) => scheduler.stop()));
  });

  it("renews the lease of a long job every 30 seconds", async () => {
    const store = new FakeLeaseStore(1, clock.now());
    const jobs = new JobRecorder(clock, () => 10 * MINUTE);
    const scheduler = schedulerFor(store, jobs.run);
    scheduler.start();
    await clock.advance(5 * MINUTE);

    expect(store.renewals).toHaveLength(10);
    expect(jobs.runs).toHaveLength(1);
    await scheduler.stop();
  });

  it("stops the job when the lease was replaced", async () => {
    const store = new FakeLeaseStore(1, clock.now());
    const jobs = new JobRecorder(clock, () => 10 * MINUTE);
    const scheduler = schedulerFor(store, jobs.run);
    scheduler.start();
    await clock.advance(10 * SECOND);
    const account = store.accounts.get("account-0");
    if (!account) throw new Error("The account is missing");
    account.leaseId = "lease-of-another-worker";
    await clock.advance(25 * SECOND);

    expect(jobs.runs).toMatchObject([{ aborted: true }]);
    expect(account.leaseId).toBe("lease-of-another-worker");
    await scheduler.stop();
  });

  it("stops the job before the lease expires if the database does not answer", async () => {
    const store = new FakeLeaseStore(1, clock.now());
    const jobs = new JobRecorder(clock, () => 10 * MINUTE);
    const scheduler = schedulerFor(store, jobs.run);
    scheduler.start();
    await clock.advance(10 * SECOND);
    store.isDown = true;
    await clock.advance(60 * SECOND);
    expect(jobs.active.size).toBe(1);
    await clock.advance(50 * SECOND);
    expect(jobs.active.size).toBe(0);
    expect(errors).toContain("renew");

    store.isDown = false;
    await clock.advance(10 * SECOND);
    expect(jobs.runs).toHaveLength(2);
    await scheduler.stop();
  });

  it("stops the job before the lease expires if a renewal never ends", async () => {
    const store = new FakeLeaseStore(1, clock.now());
    store.renew = () => new Promise(() => undefined);
    const jobs = new JobRecorder(clock, () => 10 * MINUTE);
    const scheduler = schedulerFor(store, jobs.run);
    scheduler.start();
    await clock.advance(109 * SECOND);
    expect(jobs.active.size).toBe(1);
    await clock.advance(2 * SECOND);
    expect(jobs.active.size).toBe(0);
    await scheduler.stop();
  });

  it("continues with other accounts when one job fails or hangs", async () => {
    const store = new FakeLeaseStore(3, clock.now());
    const jobs = new JobRecorder(clock, () => SECOND);
    const runJob: AccountJob = async (lease, signal) => {
      if (lease.accountId === "account-0") throw new Error("failed");
      if (lease.accountId === "account-1") await clock.sleep(24 * 60 * MINUTE, signal);
      return jobs.run(lease, signal);
    };
    const scheduler = schedulerFor(store, runJob);
    scheduler.start();
    await clock.advance(16 * MINUTE);

    expect(jobs.runs.length).toBeGreaterThanOrEqual(3);
    expect(errors.filter((stage) => stage === "job").length).toBeGreaterThanOrEqual(3);
    await scheduler.stop();
  });

  it("uses the due time that the job returns", async () => {
    const store = new FakeLeaseStore(1, clock.now());
    const starts: number[] = [];
    const begin = clock.now().getTime();
    const scheduler = schedulerFor(store, async () => {
      starts.push(clock.now().getTime() - begin);
      return { nextDueAt: new Date(clock.now().getTime() + 30 * SECOND) };
    });
    scheduler.start();
    await clock.advance(65 * SECOND);
    expect(starts).toEqual([0, 30 * SECOND, 60 * SECOND]);
    await scheduler.stop();
  });

  it.each([
    [0, 270],
    [0.5, 300],
    [0.999_999, 330],
  ])("moves the next start by at most 10 percent (random %d)", async (value, seconds) => {
    const store = new FakeLeaseStore(1, clock.now());
    const begin = clock.now().getTime();
    const scheduler = schedulerFor(store, async () => undefined, { random: () => value });
    scheduler.start();
    await clock.advance(SECOND);
    const dueAt = store.accounts.get("account-0")?.dueAt ?? 0;
    expect(Math.round((dueAt - begin) / SECOND)).toBe(seconds);
    await scheduler.stop();
  });

  it("starts work soon after an account becomes due", async () => {
    const store = new FakeLeaseStore(1, new Date(clock.now().getTime() + 42 * SECOND));
    const jobs = new JobRecorder(clock, () => SECOND);
    const scheduler = schedulerFor(store, jobs.run);
    const begin = clock.now().getTime();
    scheduler.start();
    await clock.advance(60 * SECOND);
    expect((jobs.runs[0]?.startedAt ?? 0) - begin).toBeLessThanOrEqual(47 * SECOND);
    await scheduler.stop();
  });

  it("stops all jobs, and leaves the accounts due for the next worker", async () => {
    const store = new FakeLeaseStore(6, clock.now());
    const jobs = new JobRecorder(clock, () => 10 * MINUTE);
    const scheduler = schedulerFor(store, jobs.run);
    scheduler.start();
    await clock.advance(10 * SECOND);
    await scheduler.stop();
    await settle();

    expect(jobs.active.size).toBe(0);
    for (const { leaseId, dueAt } of store.accounts.values()) {
      expect(leaseId).toBeNull();
      expect(dueAt).toBeLessThanOrEqual(clock.now().getTime());
    }
    await clock.advance(10 * MINUTE);
    expect(jobs.runs).toHaveLength(4);
  });
});

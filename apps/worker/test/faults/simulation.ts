import assert from "node:assert/strict";
import type { HealthCode } from "@inboxrove/connector-contract";
import {
  COLLECTIONS,
  claimDueAccount,
  countNewMessages,
  decodeInt64,
  disconnectAccount,
  pauseAccount,
  releaseLease,
  resumeAccount,
  type AccountLease,
  type DatabaseConnection,
} from "@inboxrove/db";
import { createAccountJob } from "../../src/account-job.js";
import type { CrashPoint } from "../../src/sync-account.js";
import { SeededRandom } from "./random.js";
import { SmallPageMailbox } from "./small-page-mailbox.js";

export const ACCOUNT_COUNT = 25;
const STEP_COUNT = 150;
const WORKER_COUNT = 4;
const SECOND_MS = 1_000;
const INTERVAL_MS = 300 * SECOND_MS;
const START = Date.parse("2026-12-26T12:00:00.000Z");
const OWNER = "owner";

const FAILURES: readonly HealthCode[] = ["timeout", "rate_limited", "unavailable", "auth_failed"];
const ACCOUNT_DATA = [
  COLLECTIONS.mailCredential,
  COLLECTIONS.mailMessage,
  COLLECTIONS.messageIdentity,
  COLLECTIONS.syncCheckpoint,
  COLLECTIONS.syncStage,
];

/** What must be true for one account. It does not use the calculations of the program. */
interface ModelAccount {
  readonly id: string;
  readonly mailbox: SmallPageMailbox;
  /** The number of the publication that showed each message for the first time. */
  readonly firstSeen: Map<string, number>;
  visible: string[];
  sequence: number;
  acknowledged: number;
  isDeleted: boolean;
}

/** One job. It stops at each crash point until the simulation lets it continue. */
interface Job {
  readonly lease: AccountLease;
  readonly crash: AbortController;
  point: CrashPoint | undefined;
  resume: () => void;
  /** Ends when the job is at the next crash point, or at its end. */
  pause: Promise<void>;
  isDone: boolean;
}

/**
 * Runs a random schedule of syncs, crashes, lost leases, mailbox changes and owner actions.
 *
 * Only one job runs at a time, from one crash point to the next. So the same seed always gives
 * the same schedule.
 */
export class Simulation {
  /** Each action with its result, to find the cause of a failure. */
  readonly log: string[] = [];
  private readonly random: SeededRandom;
  private readonly accounts: ModelAccount[] = [];
  private readonly jobs: Job[] = [];
  private time = START;
  private crashInPublication = false;

  constructor(
    private readonly connection: DatabaseConnection,
    private readonly ledgerPath: string,
    seed: number,
  ) {
    this.random = new SeededRandom(seed);
  }

  async run(): Promise<void> {
    await this.setUp();
    for (let step = 0; step < STEP_COUNT; step += 1) await this.doRandomAction();
    await this.settle();
    for (const account of this.accounts) await this.checkFinalState(account);
  }

  private readonly now = (): Date => new Date(this.time);

  private async setUp(): Promise<void> {
    const { db } = this.connection;
    for (const name of [COLLECTIONS.mailAccount, COLLECTIONS.deletionLedger, ...ACCOUNT_DATA]) {
      await db.collection(name).deleteMany({});
    }
    for (let index = 0; index < ACCOUNT_COUNT; index += 1) {
      const mailbox = new SmallPageMailbox(this.now);
      mailbox.deliver(this.random.below(6));
      this.accounts.push({
        id: `account-${index}`,
        mailbox,
        firstSeen: new Map(),
        visible: [],
        sequence: 0,
        acknowledged: 0,
        isDeleted: false,
      });
    }
    await db.collection(COLLECTIONS.mailAccount).insertMany(
      this.accounts.map(({ id }, index) => ({
        id,
        owner_id: OWNER,
        connector_kind: "imap",
        label: id,
        lifecycle_state: "active",
        generation: 1,
        fence_revision: 0,
        sync_sequence: decodeInt64("0"),
        ack_sequence: decodeInt64("0"),
        // Different times, so that the order of the claims is always the same.
        next_due_at: new Date(START - ACCOUNT_COUNT + index),
      })),
    );
  }

  private async doRandomAction(): Promise<void> {
    const action = this.random.weighted({
      startJob: 25,
      continueJob: 60,
      crashJob: 6,
      crashInPublication: 3,
      wait: 6,
      expireLeases: 3,
      changeMailbox: 14,
      newEpoch: 1,
      failure: 4,
      refresh: 6,
      acknowledge: 6,
      pauseOrResume: 4,
      disconnect: 1,
    });
    switch (action) {
      case "startJob":
        if (this.jobs.length < WORKER_COUNT) await this.startJob();
        return;
      case "continueJob":
        return this.continueJob(this.random.pick(this.jobs));
      case "crashJob":
        return this.crashJob(this.random.pick(this.jobs));
      case "crashInPublication":
        this.crashInPublication = true;
        return;
      case "wait":
        this.time += this.random.below(60) * SECOND_MS;
        return;
      case "expireLeases":
        // The jobs continue, but another worker can take their accounts now.
        this.time += 121 * SECOND_MS;
        this.log.push("all leases expire");
        return;
      default:
    }

    const account = this.random.pick(this.accounts.filter(({ isDeleted }) => !isDeleted));
    if (!account) return;
    const { mailbox, id } = account;
    switch (action) {
      case "changeMailbox": {
        const uid = this.random.pick([...mailbox.messages.keys()]);
        const change = this.random.weighted({ deliver: 3, remove: 1, flag: 1 });
        if (change === "deliver" || uid === undefined) mailbox.deliver(1 + this.random.below(4));
        else if (change === "remove") mailbox.messages.delete(uid);
        else mailbox.messages.set(uid, !mailbox.messages.get(uid));
        this.log.push(`${id}: mailbox ${change} ${uid}`);
        return;
      }
      case "newEpoch":
        mailbox.startNewEpoch();
        this.log.push(`${id}: new epoch`);
        return;
      case "failure":
        mailbox.failure = mailbox.failure ? undefined : this.random.pick(FAILURES);
        this.log.push(`${id}: provider failure ${mailbox.failure}`);
        return;
      case "refresh":
        await this.makeDue(id);
        this.log.push(`${id}: refresh`);
        return;
      case "acknowledge":
        return this.acknowledge(account);
      case "pauseOrResume":
        return this.pauseOrResume(account);
      case "disconnect":
        await disconnectAccount(this.connection, this.ledgerPath, OWNER, id);
        account.isDeleted = true;
        this.log.push(`${id}: disconnect`);
        return;
    }
  }

  private async startJob(): Promise<void> {
    const lease = await claimDueAccount(this.connection.db, this.now());
    if (!lease) return;
    const job: Job = {
      lease,
      crash: new AbortController(),
      point: undefined,
      resume: () => undefined,
      pause: Promise.resolve(),
      isDone: false,
    };
    this.jobs.push(job);
    this.log.push(`${lease.accountId}: start`);

    const run = createAccountJob({
      connection: this.connection,
      connectorFor: async ({ accountId }) => this.model(accountId).mailbox.connect(),
      clock: { now: this.now },
      random: this.random.next,
      onFailure: (_lease, error) => this.log.push(`${lease.accountId}: failure ${String(error)}`),
      atCrashPoint: async (point) => {
        if (point === "inside_publication") {
          // The transaction is open here, so another job must not run. The job can only crash.
          if (!this.crashInPublication) return;
          this.crashInPublication = false;
          this.log.push(`${lease.accountId}: crash ${point}`);
          job.crash.abort();
        } else {
          await this.stopAt(job, point);
        }
        if (job.crash.signal.aborted) throw new Error("The worker crashed");
      },
    });
    await this.waitForPause(job, async () => {
      const result = await run(lease, job.crash.signal);
      // A worker that crashed cannot give the lease back.
      if (!job.crash.signal.aborted) {
        const next = result?.nextDueAt ?? new Date(this.time + INTERVAL_MS);
        await releaseLease(this.connection.db, lease, next);
      }
    });
    await this.observe(job);
  }

  /** Runs `work` until the job stops at a crash point or ends. */
  private async waitForPause(job: Job, work: () => Promise<void>): Promise<void> {
    let ended: Promise<void> | undefined;
    const paused = new Promise<void>((resolve, reject) => {
      this.pauses.set(job, resolve);
      ended = work().then(() => {
        job.isDone = true;
        this.pauses.get(job)?.();
      });
      ended.catch((error: unknown) => {
        this.errors.push(error);
        job.isDone = true;
        this.pauses.get(job)?.();
        reject(error as Error);
      });
    });
    await paused;
  }

  private readonly pauses = new Map<Job, () => void>();
  private readonly errors: unknown[] = [];

  private stopAt(job: Job, point: CrashPoint): Promise<void> {
    return new Promise((resume) => {
      job.point = point;
      job.resume = resume;
      this.pauses.get(job)?.();
    });
  }

  private async continueJob(job: Job | undefined): Promise<void> {
    if (!job) return;
    const paused = new Promise<void>((resolve) => this.pauses.set(job, resolve));
    job.resume();
    await paused;
    if (this.errors.length > 0) throw this.errors[0];
    await this.observe(job);
  }

  private async crashJob(job: Job | undefined): Promise<void> {
    if (!job) return;
    this.log.push(`${job.lease.accountId}: crash ${job.point}`);
    job.crash.abort();
    await this.continueJob(job);
  }

  /** Compares the account with the model after each step of a job. */
  private async observe(job: Job): Promise<void> {
    if (job.isDone) this.jobs.splice(this.jobs.indexOf(job), 1);
    const account = this.model(job.lease.accountId);
    this.log.push(`${account.id}: ${job.isDone ? "end" : job.point}`);
    if (account.isDeleted) return this.checkDeleted(account);

    const { db } = this.connection;
    const doc = await db.collection(COLLECTIONS.mailAccount).findOne({ id: account.id });
    const sequence = Number(doc?.sync_sequence);
    if (sequence !== account.sequence) {
      assert.equal(sequence, account.sequence + 1, "a publication was lost or came two times");
      account.sequence = sequence;
      const checkpoint = await db
        .collection(COLLECTIONS.syncCheckpoint)
        .findOne({ account_id: account.id });
      if (checkpoint?.mode === "baseline") account.acknowledged = sequence;
      account.visible = await this.visibleKeys(account.id);
      for (const key of account.visible) {
        if (!account.firstSeen.has(key)) account.firstSeen.set(key, sequence);
      }
      this.log.push(`${account.id}: publication ${sequence} (${checkpoint?.mode})`);
    }
    await this.checkAccount(account);
  }

  private async checkAccount(account: ModelAccount): Promise<void> {
    const { db } = this.connection;
    const { id } = account;
    const doc = await db.collection(COLLECTIONS.mailAccount).findOne({ id });
    assert.equal(Number(doc?.ack_sequence), account.acknowledged, "an acknowledgement was lost");
    assert.deepEqual(await this.visibleKeys(id), account.visible, "staging changed the messages");
    const newCount = account.visible.filter(
      (key) => (account.firstSeen.get(key) ?? 0) > account.acknowledged,
    ).length;
    assert.equal(await countNewMessages(db, OWNER, id), newCount, "the new count is wrong");
  }

  private async checkFinalState(account: ModelAccount): Promise<void> {
    if (account.isDeleted) return this.checkDeleted(account);
    await this.checkAccount(account);
    const { db } = this.connection;
    const { id, mailbox, firstSeen } = account;

    const messages = await db
      .collection(COLLECTIONS.mailMessage)
      .find({ account_id: id })
      .toArray();
    const stored = messages
      .map((doc) => `${doc.source_epoch}/${doc.source_key}/${doc.unread}`)
      .sort();
    const expected = [...mailbox.messages]
      .map(([uid, unread]) => `${mailbox.epoch}/${uid}/${unread}`)
      .sort();
    assert.deepEqual(stored, expected, "the messages are not the same as in the mailbox");

    const receipts = await db
      .collection(COLLECTIONS.messageIdentity)
      .find({ account_id: id })
      .toArray();
    const receiptKeys = receipts.map((doc) => `${doc.source_epoch}/${doc.source_key}`);
    assert.equal(new Set(receiptKeys).size, receiptKeys.length, "a message has two receipts");
    for (const doc of receipts) {
      const key = `${doc.source_epoch}/${doc.source_key}`;
      assert.equal(Number(doc.first_seen_sequence), firstSeen.get(key), "a receipt changed");
    }
    const stages = await db.collection(COLLECTIONS.syncStage).countDocuments({ account_id: id });
    assert.equal(stages, 0, "staging data stays after the publication");
  }

  private async checkDeleted({ id }: ModelAccount): Promise<void> {
    const { db } = this.connection;
    assert.equal(await db.collection(COLLECTIONS.mailAccount).countDocuments({ id }), 0);
    for (const name of ACCOUNT_DATA) {
      const count = await db.collection(name).countDocuments({ account_id: id });
      assert.equal(count, 0, `a deleted account has data in ${name}`);
    }
  }

  /**
   * Ends all faults, and then lets each account complete two passes. The first pass can be an
   * old scan that a worker did not finish. The second pass must find each later change.
   */
  private async settle(): Promise<void> {
    this.log.push("no more faults");
    this.crashInPublication = false;
    while (this.jobs.length > 0) await this.continueJob(this.jobs[0]);
    this.time += 121 * SECOND_MS;
    for (const { mailbox } of this.accounts) mailbox.failure = undefined;
    // This has the same result as a new password from the owner.
    await this.connection.db
      .collection(COLLECTIONS.mailAccount)
      .updateMany({}, { $set: { lifecycle_state: "active" } });
    await this.syncAll();
    await this.syncAll();
  }

  private async syncAll(): Promise<void> {
    const accounts = this.accounts.filter(({ isDeleted }) => !isDeleted);
    const before = accounts.map(({ sequence }) => sequence);
    for (const { id } of accounts) await this.makeDue(id);
    for (let count = 0; count < accounts.length; count += 1) {
      await this.startJob();
      while (this.jobs.length > 0) await this.continueJob(this.jobs[0]);
    }
    assert.deepEqual(
      accounts.map(({ sequence }) => sequence),
      before.map((sequence) => sequence + 1),
      "an account did not recover",
    );
  }

  private async acknowledge(account: ModelAccount): Promise<void> {
    // The owner can have an old page open, so the number can be too small.
    const seen = Math.max(0, account.sequence - this.random.below(3));
    await this.connection.db
      .collection(COLLECTIONS.mailAccount)
      .updateOne({ id: account.id }, { $max: { ack_sequence: decodeInt64(String(seen)) } });
    account.acknowledged = Math.max(account.acknowledged, seen);
    this.log.push(`${account.id}: acknowledge ${seen}`);
    await this.checkAccount(account);
  }

  private async pauseOrResume({ id }: ModelAccount): Promise<void> {
    const { db } = this.connection;
    const doc = await db.collection(COLLECTIONS.mailAccount).findOne({ id });
    const generation = Number(doc?.generation);
    if (doc?.lifecycle_state === "paused") {
      await resumeAccount(db, OWNER, id, generation, this.now());
      this.log.push(`${id}: resume`);
    } else {
      await pauseAccount(db, OWNER, id, generation);
      this.log.push(`${id}: pause`);
    }
  }

  private async makeDue(id: string): Promise<void> {
    await this.connection.db
      .collection(COLLECTIONS.mailAccount)
      .updateOne({ id, lifecycle_state: "active" }, { $set: { next_due_at: this.now() } });
  }

  private async visibleKeys(id: string): Promise<string[]> {
    const docs = await this.connection.db
      .collection(COLLECTIONS.mailMessage)
      .find({ account_id: id }, { projection: { source_epoch: 1, source_key: 1 } })
      .toArray();
    return docs.map((doc) => `${doc.source_epoch}/${doc.source_key}`).sort();
  }

  private model(id: string): ModelAccount {
    const account = this.accounts.find((item) => item.id === id);
    if (!account) throw new Error(`Unknown account ${id}`);
    return account;
  }
}

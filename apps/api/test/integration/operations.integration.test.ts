import { randomUUID } from "node:crypto";
import process from "node:process";
import {
  COLLECTIONS,
  claimDueAccount,
  connectDatabase,
  migrateDatabase,
  provisionLocalOwner,
  recordHeartbeat,
  releaseLease,
  requestRefresh,
  type DatabaseConnection,
  type MailAccountDoc,
} from "@inboxrove/db";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { buildApp, hashPassword } from "../../src/index.js";
import { PASSWORD, signIn, testAccount, testOptions } from "./test-app.js";

const mongoUri = process.env.MONGO_URI ?? "mongodb://127.0.0.1:27017/?replicaSet=rs0";
const HOUR_MS = 3_600_000;

describe("Refresh and health routes", () => {
  let connection: DatabaseConnection;
  let app: Awaited<ReturnType<typeof buildApp>>;
  let headers: Record<string, string>;
  let ownerId: string;

  const accounts = () => connection.db.collection<MailAccountDoc>(COLLECTIONS.mailAccount);
  const refresh = (id: string) =>
    app.inject({ method: "POST", url: `/api/accounts/${id}/refresh`, headers });
  const add = async (fields: Parameters<typeof testAccount>[1] = {}): Promise<string> => {
    const account = testAccount(ownerId, {
      next_due_at: new Date(Date.now() + HOUR_MS),
      ...fields,
    });
    await accounts().insertOne(account);
    return account.id;
  };
  const claim = () => claimDueAccount(connection.db, new Date());

  beforeAll(async () => {
    connection = await connectDatabase(mongoUri, "inboxrove_operations_test");
    await connection.db.dropDatabase();
    await migrateDatabase(connection.db);
    ({ ownerId } = await provisionLocalOwner(connection, await hashPassword(PASSWORD)));
    app = await buildApp(testOptions(connection));
    headers = await signIn(app);
  });
  beforeEach(async () => {
    await accounts().deleteMany({});
    await connection.db.collection(COLLECTIONS.workerHeartbeat).deleteMany({});
  });
  afterAll(async () => {
    await app.close();
    await connection.db.dropDatabase();
    await connection.close();
  });

  it("makes one job from ten requests, also while the job runs", async () => {
    const id = await add();
    expect(await claim()).toBeNull();
    const responses = await Promise.all(Array.from({ length: 10 }, () => refresh(id)));
    expect(responses.map(({ statusCode }) => statusCode)).toEqual(Array(10).fill(202));
    const states = responses.map((response) => response.json<{ status: string }>().status).sort();
    expect(states).toEqual([...Array<string>(9).fill("already_scheduled"), "scheduled"]);

    const lease = await claim();
    if (!lease) throw new Error("The account is not due");
    expect((await refresh(id)).json()).toEqual({ status: "already_scheduled" });
    await releaseLease(connection.db, lease, new Date(Date.now() + HOUR_MS));
    expect(await claim()).toBeNull();
    expect((await refresh(id)).json()).toEqual({ status: "scheduled" });
  });

  it("makes one job when the second request has the earlier time", async () => {
    const id = await add();
    const now = Date.now();
    const request = (time: number) => requestRefresh(connection.db, ownerId, id, new Date(time));
    expect(await request(now)).toBe("scheduled");
    expect(await request(now - 5)).toBe("already_scheduled");
  });

  it("tries a failed account again, but not before the time that the provider gave", async () => {
    const failed = await add({ health_code: "unavailable", failure_count: 3 });
    const limited = await add({ health_code: "rate_limited", failure_count: 1 });
    expect((await refresh(failed)).json()).toEqual({ status: "scheduled" });
    expect((await refresh(limited)).json()).toEqual({ status: "already_scheduled" });
    expect((await claim())?.accountId).toBe(failed);
    expect(await claim()).toBeNull();
  });

  it("refuses an account that does not sync, and an account that does not exist", async () => {
    const paused = await add({ lifecycle_state: "paused", next_due_at: null });
    const deleting = await add({ lifecycle_state: "deleting", next_due_at: null });
    expect((await refresh(paused)).json()).toMatchObject({ code: "stale_generation" });
    for (const id of [deleting, randomUUID()]) expect((await refresh(id)).statusCode).toBe(404);
    expect(await claim()).toBeNull();
  });

  it("is ready only while the worker gives a sign, and shows the time in the metrics", async () => {
    const ready = () => app.inject({ url: "/readyz" });
    const metrics = async () => (await app.inject({ url: "/metrics" })).body;
    expect((await ready()).json()).toMatchObject({ code: "worker_inactive", retryable: true });
    expect(await metrics()).toContain(" 0\n");

    const now = new Date();
    await recordHeartbeat(connection.db, now);
    expect((await ready()).json()).toEqual({ status: "ok" });
    expect(await metrics()).toContain(
      `inboxrove_worker_heartbeat_timestamp_seconds{role="worker"} ${now.getTime() / 1_000}\n`,
    );

    await recordHeartbeat(connection.db, new Date(Date.now() - 61_000));
    expect((await ready()).statusCode).toBe(503);
    expect((await app.inject({ url: "/healthz" })).statusCode).toBe(200);
  });
});

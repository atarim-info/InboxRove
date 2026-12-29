import process from "node:process";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  COLLECTIONS,
  claimTextRequest,
  connectDatabase,
  findMessageText,
  finishTextRequest,
  migrateDatabase,
  requestMessageText,
  type DatabaseConnection,
  type MailAccountDoc,
  type TextClaim,
} from "../../src/index.js";

const mongoUri = process.env.MONGO_URI ?? "mongodb://127.0.0.1:27017/?replicaSet=rs0";
// In the future, so that MongoDB itself deletes nothing during the test.
const NOW = new Date("2099-12-29T12:00:00.000Z");
const at = (seconds: number): Date => new Date(NOW.getTime() + seconds * 1_000);
const OWNER = "owner-1";
const LOADING = { status: "loading" } as const;
const READY = {
  status: "ready",
  text: "First\nhttps://a.test/",
  isCut: false,
  links: [{ start: 6, end: 21, url: "https://a.test/" }],
} as const;

describe("The text of an opened message", () => {
  let connection: DatabaseConnection;
  const texts = () => connection.db.collection(COLLECTIONS.messageText);
  const request = (id: string, now = NOW, account: Partial<MailAccountDoc> = {}) =>
    requestMessageText(
      connection.db,
      { id, owner_id: OWNER },
      { id: "account-1", lifecycle_state: "active", ...account } as MailAccountDoc,
      now,
    );
  const find = (id: string, now = NOW, ownerId = OWNER) =>
    findMessageText(connection.db, ownerId, id, now);
  const claim = async (now = NOW): Promise<TextClaim> => {
    const found = await claimTextRequest(connection.db, now);
    if (!found) throw new Error("There is no request");
    return found;
  };

  beforeAll(async () => {
    connection = await connectDatabase(mongoUri, "inboxrove_message_text_test");
    await connection.db.dropDatabase();
    await migrateDatabase(connection.db);
  });
  beforeEach(() => texts().deleteMany({}));
  afterAll(async () => {
    await connection.db.dropDatabase();
    await connection.close();
  });

  it("goes from the request to the text, and only one worker takes the request", async () => {
    expect(await find("m1")).toBeNull();
    const answers = await Promise.all(Array.from({ length: 5 }, () => request("m1")));
    expect(answers).toEqual(answers.map(() => LOADING));
    const claims = await Promise.all(
      Array.from({ length: 5 }, () => claimTextRequest(connection.db, NOW)),
    );
    const taken = claims.filter((item) => item !== null);
    expect(taken).toEqual([
      { owner_id: OWNER, account_id: "account-1", message_id: "m1", claimed_at: NOW },
    ]);
    expect(await find("m1")).toEqual(LOADING);
    for (const item of taken) await finishTextRequest(connection.db, item, READY, NOW);
    expect(await find("m1")).toEqual(READY);
    expect(await request("m1")).toEqual(READY);
    expect(await find("m1", NOW, "owner-2")).toBeNull();
  });

  it("does not give the text after one hour, and MongoDB deletes it", async () => {
    await request("m1");
    await finishTextRequest(connection.db, await claim(), READY, at(60));
    expect(await find("m1", at(3_659))).toEqual(READY);
    expect(await find("m1", at(3_660))).toBeNull();
    const indexes = await texts().listIndexes().toArray();
    expect(indexes.find(({ name }) => name === "ttl_text_expiry")).toMatchObject({
      key: { expires_at: 1 },
      expireAfterSeconds: 0,
    });
    // MongoDB deletes some seconds or minutes later. A new request does not wait for it.
    expect(await request("m1", at(3_660))).toEqual(LOADING);
    expect(await texts().findOne({ message_id: "m1" })).not.toHaveProperty("text");
    expect(await texts().findOne({ message_id: "m1" })).not.toHaveProperty("links");
  });

  it("starts again after a failure, but not by itself", async () => {
    await request("m1");
    const failed = { status: "failed", problem: "timeout" } as const;
    await finishTextRequest(connection.db, await claim(), failed, NOW);
    expect(await find("m1")).toEqual(failed);
    expect(await claimTextRequest(connection.db, at(600))).toBeNull();
    expect(await request("m1")).toEqual(LOADING);
    await claim();
  });

  it("gives the request of a stopped worker to another one", async () => {
    await request("m1");
    const old = await claim();
    expect(await claimTextRequest(connection.db, at(119))).toBeNull();
    const next = await claim(at(120));
    await finishTextRequest(connection.db, old, READY, at(121));
    expect(await find("m1")).toEqual(LOADING);
    // This worker stops in the correct way, so nobody must wait.
    await finishTextRequest(connection.db, next, LOADING, at(121));
    await claim(at(122));
  });

  it.each([
    [{ lifecycle_state: "paused" }, "account_not_active"],
    [{ lifecycle_state: "reauthorization_required" }, "account_not_active"],
    [{ health_code: "rate_limited" }, "rate_limited"],
  ] as const)("does not contact the provider of an account with %j", async (account, problem) => {
    expect(await request("m1", NOW, account)).toEqual({ status: "failed", problem });
    expect(await texts().countDocuments()).toBe(0);
  });

  it("does not bring back the text of a disconnected account", async () => {
    await request("m1");
    const taken = await claim();
    await texts().deleteMany({});
    await finishTextRequest(connection.db, taken, READY, NOW);
    expect(await texts().countDocuments()).toBe(0);
  });
});

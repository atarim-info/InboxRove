import { randomBytes } from "node:crypto";
import process from "node:process";
import { createLogger } from "@inboxrove/core";
import {
  COLLECTIONS,
  connectDatabase,
  createImapAccount,
  findAccount,
  listMessages,
  migrateDatabase,
  readHeartbeat,
  requestRefresh,
  type DatabaseConnection,
} from "@inboxrove/db";
import type { Alert } from "@inboxrove/notify";
import { encryptSecret } from "@inboxrove/vault";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DestinationPolicy } from "../../../../packages/connector-imap/src/index.js";
import { ImapTestServer } from "../../../../packages/test-kit/src/index.js";
import { startWorker, type AlertOptions, type RunningWorker } from "../../src/worker.js";

const mongoUri = process.env.MONGO_URI ?? "mongodb://127.0.0.1:27017/?replicaSet=rs0";
const USER = "owner@example.test";
const PASSWORD = "fake-worker-password";
const OWNER = "owner";
const KEYS = new Map([[1, randomBytes(32)]]);

const mail = (subject: string) => ({
  headers: `From: a@example.test\r\nTo: ${USER}\r\nSubject: ${subject}`,
  body: "Text",
  receivedAt: new Date(),
  unread: true,
});

describe("Worker process", () => {
  let connection: DatabaseConnection;
  let server: ImapTestServer;
  let worker: RunningWorker | undefined;
  let logs: string[];

  const start = (alerts?: AlertOptions) => {
    worker = startWorker({
      alerts,
      connection,
      readKeys: () => KEYS,
      logger: createLogger({ destination: { write: (line: string) => void logs.push(line) } }),
      concurrency: 2,
      pollIntervalMs: 3_600_000,
      imap: {
        security: "plaintext-for-tests",
        timeoutMs: 5_000,
        destinations: new DestinationPolicy({
          allowedHosts: ["127.0.0.1"],
          allowLoopbackForTests: true,
        }),
      },
    });
  };
  const addAccount = (id: string, password: string) =>
    createImapAccount(
      connection,
      OWNER,
      {
        id,
        label: id,
        config: { host: "127.0.0.1", port: server.port, username: USER },
        credential: encryptSecret(KEYS, password, { ownerId: OWNER, accountId: id }),
      },
      new Date(),
    );
  const subjects = async () =>
    (await listMessages(connection.db, OWNER, { limit: 10 }))?.messages.map((m) => m.subject);
  const waitFor = <T>(check: () => Promise<T>) => vi.waitFor(check, { timeout: 15_000 });

  beforeAll(async () => {
    connection = await connectDatabase(mongoUri, "inboxrove_worker_test");
    await connection.db.dropDatabase();
    await migrateDatabase(connection.db);
  });
  beforeEach(async () => {
    logs = [];
    server = await ImapTestServer.start({ user: USER, password: PASSWORD });
    for (const name of Object.values(COLLECTIONS)) {
      if (name !== COLLECTIONS.systemMeta) await connection.db.collection(name).deleteMany({});
    }
  });
  afterEach(async () => {
    await worker?.stop();
    worker = undefined;
    await server.close();
  });
  afterAll(async () => {
    await connection.db.dropDatabase();
    await connection.close();
  });

  it("reads a new account with its stored password, and reads again after a refresh", async () => {
    server.deliver([mail("First")]);
    await addAccount("good", PASSWORD);
    start();
    await waitFor(async () => expect(await subjects()).toEqual(["First"]));
    expect(await readHeartbeat(connection.db)).toBeInstanceOf(Date);

    server.deliver([mail("Second")]);
    await waitFor(async () =>
      expect(await requestRefresh(connection.db, OWNER, "good", new Date())).toBe("scheduled"),
    );
    await waitFor(async () => expect(await subjects()).toHaveLength(2));
  });

  it("stops the sync of an account after a refused sign-in, and other accounts continue", async () => {
    server.deliver([mail("First")]);
    await addAccount("bad", "wrong-password");
    await addAccount("good", PASSWORD);
    start();
    await waitFor(async () => {
      expect(await findAccount(connection.db, OWNER, "bad")).toMatchObject({
        lifecycle_state: "reauthorization_required",
        health_code: "auth_failed",
      });
      expect(await subjects()).toEqual(["First"]);
    });
    const text = logs.join("\n");
    expect(text).toContain("Sync failed");
    for (const secret of [PASSWORD, "wrong-password", USER]) expect(text).not.toContain(secret);
  });

  it("sends one alert for new mail, and none for the first check", async () => {
    const sent: Alert[] = [];
    server.deliver([mail("First")]);
    await addAccount("good", PASSWORD);
    start({
      hasNewMailAlerts: true,
      stoppedAfterMs: 0,
      quietMs: 0,
      notifier: {
        send: async (alert) => {
          sent.push(alert);
          throw new Error("The alert server does not work");
        },
      },
    });
    await waitFor(async () => expect(await subjects()).toHaveLength(1));
    const refresh = () =>
      waitFor(async () =>
        expect(await requestRefresh(connection.db, OWNER, "good", new Date())).toBe("scheduled"),
      );
    await refresh();
    server.deliver([mail("Second"), mail("Third")]);
    await refresh();
    await waitFor(async () => expect(await subjects()).toHaveLength(3));
    // The alert failed, but the sync continues, and the alert does not come again.
    await refresh();
    await refresh();
    expect(sent).toEqual([{ type: "new_mail", accountCount: 1, messageCount: 2 }]);
    expect(await findAccount(connection.db, OWNER, "good")).toMatchObject({ health_code: null });
  });

  it("stops in a short time, and gives its leases back", async () => {
    server.silent = true;
    await addAccount("good", PASSWORD);
    start();
    await waitFor(async () =>
      expect((await findAccount(connection.db, OWNER, "good"))?.lease_id).toEqual(
        expect.any(String),
      ),
    );
    const startedAt = Date.now();
    await worker?.stop();
    expect(Date.now() - startedAt).toBeLessThan(2_000);
    const account = await findAccount(connection.db, OWNER, "good");
    expect(account?.lease_id).toBeNull();
    expect(account?.next_due_at?.getTime()).toBeLessThanOrEqual(Date.now());
  });
});

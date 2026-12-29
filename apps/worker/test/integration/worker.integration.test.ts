import { randomBytes } from "node:crypto";
import process from "node:process";
import { createLogger } from "@inboxrove/core";
import { createAuthorizationUrl, signInCodeSecret } from "@inboxrove/connector-gmail";
import {
  COLLECTIONS,
  connectDatabase,
  countNewMessages,
  createGmailAccount,
  createImapAccount,
  findAccount,
  findCredential,
  findMessageText,
  listMessages,
  migrateDatabase,
  readHeartbeat,
  reconnectAccount,
  requestMessageText,
  requestRefresh,
  type DatabaseConnection,
} from "@inboxrove/db";
import {
  findForbiddenGmailRequests,
  findForbiddenImapCommands,
} from "@inboxrove/connector-contract/testing";
import type { Alert } from "@inboxrove/notify";
import { decryptSecret, encryptSecret } from "@inboxrove/vault";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { DestinationPolicy } from "../../../../packages/connector-imap/src/index.js";
import { FakeGoogle, ImapTestServer } from "../../../../packages/test-kit/src/index.js";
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
  let google: FakeGoogle;

  const start = (alerts?: AlertOptions) => {
    worker = startWorker({
      alerts,
      connection,
      readKeys: () => KEYS,
      logger: createLogger({ destination: { write: (line: string) => void logs.push(line) } }),
      concurrency: 2,
      pollIntervalMs: 3_600_000,
      gmail: google,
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
    google = new FakeGoogle();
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

  it("gets a token with the sign-in code of Google, and reads the mail", async () => {
    const id = "gmail";
    const context = { ownerId: OWNER, accountId: id };
    const redirectUri = "http://localhost:3000/api/accounts/oauth/gmail/callback";
    const verifier = "fake-verifier";
    const signInUrl = (value: string) => {
      const request = { clientId: google.clientId, redirectUri, state: "s", verifier: value };
      return createAuthorizationUrl(request);
    };
    const signIn = async (generation: number, code: string) => {
      const secret = signInCodeSecret({ code, verifier, redirectUri });
      const credential = encryptSecret(KEYS, secret, context);
      const values = { connectorKind: "gmail", credential } as const;
      await reconnectAccount(connection, OWNER, id, generation, values, new Date());
    };
    google.deliver([mail("From Gmail")]);
    await createGmailAccount(connection.db, OWNER, { id, label: id }, new Date());
    await signIn(1, "wrong-code");
    start();
    await waitFor(async () =>
      expect(await findAccount(connection.db, OWNER, id)).toMatchObject({
        lifecycle_state: "reauthorization_required",
        health_code: "auth_failed",
      }),
    );

    await signIn(2, google.approve(signInUrl(verifier)).code);
    await waitFor(async () => expect(await subjects()).toEqual(["From Gmail"]));
    const credential = await findCredential(connection.db, OWNER, id);
    if (!credential) throw new Error("The token is missing");
    expect(JSON.parse(decryptSecret(KEYS, credential, context))).toEqual({
      refreshToken: google.refreshToken,
    });
    google.deliver([mail("Next")]);
    await waitFor(async () =>
      expect(await requestRefresh(connection.db, OWNER, id, new Date())).toBe("scheduled"),
    );
    await waitFor(async () => expect(await subjects()).toHaveLength(2));
    expect(logs.join("\n")).not.toContain(google.refreshToken);
  });

  it("changes an IMAP account to the Google sign-in, and replaces the list one time", async () => {
    const id = "switched";
    const context = { ownerId: OWNER, accountId: id };
    const redirectUri = "http://localhost:3000/api/accounts/oauth/gmail/callback";
    const verifier = "fake-verifier";
    server.deliver([mail("First")]);
    google.deliver([mail("First"), mail("Second")]);
    await addAccount(id, PASSWORD);
    start();
    await waitFor(async () => {
      expect(await subjects()).toEqual(["First"]);
      expect((await findAccount(connection.db, OWNER, id))?.lease_id).toBeNull();
    });
    await connection.db
      .collection(COLLECTIONS.mailAccount)
      .updateOne({ id }, { $set: { "imap_config.host": "imap.gmail.com" } });

    const request = { clientId: google.clientId, redirectUri, state: "s", verifier };
    const { code } = google.approve(createAuthorizationUrl(request));
    const secret = signInCodeSecret({ code, verifier, redirectUri });
    const values = {
      connectorKind: "gmail",
      credential: encryptSecret(KEYS, secret, context),
    } as const;
    const result = await reconnectAccount(connection, OWNER, id, 1, values, new Date());
    expect(result.status).toBe("ok");
    // The old list stays until the first check with Google is complete.
    expect(await subjects()).toContain("First");

    await waitFor(async () => expect(await subjects()).toHaveLength(2));
    expect((await subjects())?.sort()).toEqual(["First", "Second"]);
    const account = await findAccount(connection.db, OWNER, id);
    expect(account).toMatchObject({ connector_kind: "gmail", health_code: null });
    expect(account).not.toHaveProperty("imap_config");
    // The change is silent: no message is new because of it.
    expect(await countNewMessages(connection.db, OWNER, id)).toBe(0);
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

  describe("The text of an opened message", () => {
    const ask = async () => {
      const page = await listMessages(connection.db, OWNER, { limit: 1 });
      const [message] = page?.messages ?? [];
      if (!message) throw new Error("There is no message");
      const account = await findAccount(connection.db, OWNER, message.account_id);
      if (!account) throw new Error("There is no account");
      await requestMessageText(connection.db, message, account, new Date());
      return () => findMessageText(connection.db, OWNER, message.id, new Date());
    };
    const body = "First line\r\n\r\nPrivate last line";
    const ready = {
      status: "ready",
      text: "First line\n\nPrivate last line",
      isCut: false,
      links: [],
    };

    it("comes from IMAP, and the message stays unread", async () => {
      server.deliver([{ ...mail("First"), body }]);
      await addAccount("good", PASSWORD);
      start();
      await waitFor(async () => expect(await subjects()).toEqual(["First"]));
      expect(server.trace.join("\n")).not.toContain("524288");
      const find = await ask();
      await waitFor(async () => expect(await find()).toEqual(ready));
      expect(findForbiddenImapCommands(server.trace)).toEqual([]);
      const page = await listMessages(connection.db, OWNER, { limit: 1 });
      expect(page?.messages[0]?.unread).toBe(true);
      expect(logs.join("\n")).not.toContain("Private");
    });

    it("comes from Gmail", async () => {
      const id = "gmail";
      const secret = JSON.stringify({ refreshToken: google.refreshToken });
      const credential = encryptSecret(KEYS, secret, { ownerId: OWNER, accountId: id });
      const values = { connectorKind: "gmail", credential } as const;
      google.deliver([{ ...mail("First"), body }]);
      await createGmailAccount(connection.db, OWNER, { id, label: id }, new Date());
      await reconnectAccount(connection, OWNER, id, 1, values, new Date());
      start();
      await waitFor(async () => expect(await subjects()).toEqual(["First"]));
      expect(google.trace.join("\n")).not.toContain("format=full");
      const find = await ask();
      await waitFor(async () => expect(await find()).toEqual(ready));
      expect(findForbiddenGmailRequests(google.trace)).toEqual([]);
    });

    it("gives a reason if the message is not there, and does not change the account", async () => {
      const [uid = 0] = server.deliver([mail("First")]);
      await addAccount("good", PASSWORD);
      start();
      await waitFor(async () => expect(await subjects()).toEqual(["First"]));
      server.remove(uid);
      const find = await ask();
      const failed = { status: "failed", problem: "message_missing" };
      await waitFor(async () => expect(await find()).toEqual(failed));
      const account = await findAccount(connection.db, OWNER, "good");
      expect(account).toMatchObject({ health_code: null, lifecycle_state: "active" });
    });

    it("logs why a message has no text, without its content", async () => {
      const headers = `${mail("Private subject").headers}\r\nContent-Type: image/png`;
      server.deliver([{ ...mail(""), headers, body: "PRIVATE" }]);
      await addAccount("good", PASSWORD);
      start();
      await waitFor(async () => expect(await subjects()).toEqual(["Private subject"]));
      const find = await ask();
      await waitFor(async () => expect(await find()).toMatchObject({ status: "ready", text: "" }));
      const entry = logs.find((line) => line.includes("no readable text"));
      expect(JSON.parse(entry ?? "{}")).toMatchObject({
        accountId: "good",
        hasAnswer: true,
        byteCount: 7,
        partTypes: ["image/png"],
      });
      expect(logs.join("\n")).not.toMatch(/private/i);
    });

    it("waits for the next worker when this one stops", async () => {
      server.deliver([mail("First")]);
      await addAccount("good", PASSWORD);
      start();
      await waitFor(async () => expect(await subjects()).toEqual(["First"]));
      server.silent = true;
      const commands = server.trace.length;
      const find = await ask();
      const openedBefore = server.openConnections;
      await waitFor(async () =>
        expect(server.openConnections + server.trace.length).toBeGreaterThan(
          openedBefore + commands,
        ),
      );
      await worker?.stop();
      expect(await find()).toEqual({ status: "loading" });
      server.silent = false;
      start();
      await waitFor(async () => expect(await find()).toMatchObject({ status: "ready" }));
    });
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

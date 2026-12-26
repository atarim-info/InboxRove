import { randomBytes } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { SESSION_COOKIE, buildApp, hashPassword } from "@inboxrove/api";
import type { ReadOnlyImapOptions } from "@inboxrove/connector-imap";
import { createLogger } from "@inboxrove/core";
import {
  connectDatabase,
  migrateDatabase,
  provisionLocalOwner,
  type DatabaseConnection,
} from "@inboxrove/db";
import { startWorker } from "@inboxrove/worker";
import { compareSnapshots, takeSnapshot, type MailboxSnapshot } from "./snapshot.js";
import { findForbiddenCommands } from "./trace.js";

/** Only this command uses this database. It is empty before and after each run. */
export const DATABASE_NAME = "inboxrove_live_check";
const ORIGIN = "http://localhost";
const STEP_TIMEOUT_MS = 300_000;
const SYNC_CHECK_MS = 500;

export interface LiveCheckOptions {
  readonly mongoUri: string;
  readonly imap: Omit<ReadOnlyImapOptions, "onCommand">;
  readonly onStep?: (text: string) => void;
}

/** This report has no address, no password and no text of a message. */
export interface LiveCheckReport {
  readonly passed: boolean;
  readonly host: string;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly completedSteps: readonly string[];
  readonly problems: readonly string[];
  readonly inboxMessages: number;
  readonly folders: readonly string[];
  readonly commands: readonly string[];
}

/** Uses InboxRove with one real mailbox, and then checks that the mailbox is the same. */
export async function checkMailbox(options: LiveCheckOptions): Promise<LiveCheckReport> {
  const { mongoUri, onStep = () => undefined } = options;
  const startedAt = new Date().toISOString();
  const commands: string[] = [];
  const imap = { ...options.imap, onCommand: (line: string) => void commands.push(line) };
  const completedSteps: string[] = [];
  const problems: string[] = [];
  const step = (text: string) => {
    completedSteps.push(text);
    onStep(text);
  };

  const before = await takeSnapshot(imap);
  step("snapshot before");
  try {
    await useInboxRove(mongoUri, imap, step);
  } catch (error) {
    problems.push(error instanceof Error ? error.message : String(error));
  }
  let after: MailboxSnapshot | undefined;
  try {
    after = await takeSnapshot(imap);
    step("snapshot after");
    problems.push(...compareSnapshots(before, after));
  } catch {
    problems.push("The second snapshot failed, so the result is not known.");
  }
  problems.push(...findForbiddenCommands(commands).map((line) => `Forbidden command: ${line}`));

  return {
    passed: problems.length === 0,
    host: imap.host,
    startedAt,
    finishedAt: new Date().toISOString(),
    completedSteps,
    problems,
    inboxMessages: before.flags.size,
    folders: [...before.folders.keys()],
    commands,
  };
}

type CommandListener = Required<Pick<ReadOnlyImapOptions, "onCommand">>;

/** Does what the owner does: add an account, read mail, refresh, open a message, disconnect. */
async function useInboxRove(
  mongoUri: string,
  imap: ReadOnlyImapOptions & CommandListener,
  step: (text: string) => void,
): Promise<void> {
  const connection = await connectDatabase(mongoUri, DATABASE_NAME);
  const directory = await mkdtemp(join(tmpdir(), "inboxrove-live-check-"));
  try {
    await connection.db.dropDatabase();
    await migrateDatabase(connection.db);
    await runSteps(connection, join(directory, "ledger.json"), imap, step);
  } finally {
    // The database has data from a real mailbox.
    await connection.db.dropDatabase();
    await connection.close();
    await rm(directory, { recursive: true, force: true });
  }
}

interface AccountView {
  readonly id: string;
  readonly lastSuccessAt: string | null;
  readonly health: { readonly code: string | null };
}

async function runSteps(
  connection: DatabaseConnection,
  deletionLedgerPath: string,
  imap: ReadOnlyImapOptions & CommandListener,
  step: (text: string) => void,
): Promise<void> {
  const ownerPassword = randomBytes(24).toString("base64url");
  await provisionLocalOwner(connection, await hashPassword(ownerPassword));
  const keys = new Map([[1, randomBytes(32)]]);
  const logger = createLogger({ destination: { write: () => undefined } });
  const { host, port, user, password, ...connectionOptions } = imap;
  const app = await buildApp({
    connection,
    readKeys: () => keys,
    destinations: imap.destinations,
    deletionLedgerPath,
    sessionSecret: randomBytes(32).toString("hex"),
    ackTokenSecret: randomBytes(32).toString("hex"),
    allowedOrigins: [ORIGIN],
    logger,
  });
  const worker = startWorker({
    connection,
    readKeys: () => keys,
    logger,
    concurrency: 1,
    pollIntervalMs: 3_600_000,
    imap: connectionOptions,
  });

  let headers: Record<string, string> = { origin: ORIGIN };
  const request = async (method: "GET" | "POST" | "DELETE", url: string, payload?: object) => {
    const response = await app.inject({ method, url, headers, ...(payload && { payload }) });
    if (response.statusCode >= 400) {
      throw new Error(`InboxRove answered ${response.statusCode} to ${method} ${url}.`);
    }
    return response;
  };
  /** Waits for a complete pass that is newer than `previous`. */
  const waitForSync = async (previous: string | null): Promise<string> => {
    for (const end = Date.now() + STEP_TIMEOUT_MS; Date.now() < end; await sleep(SYNC_CHECK_MS)) {
      const { accounts } = (await request("GET", "/api/accounts")).json<{
        accounts: AccountView[];
      }>();
      const code = accounts[0]?.health.code;
      if (code) throw new Error(`The sync failed: ${code}.`);
      const lastSuccessAt = accounts[0]?.lastSuccessAt;
      if (lastSuccessAt && lastSuccessAt !== previous) return lastSuccessAt;
    }
    throw new Error("The sync did not end in 5 minutes.");
  };

  try {
    const login = await request("POST", "/api/auth/login", { password: ownerPassword });
    headers = {
      ...headers,
      "x-csrf-token": login.json<{ csrfToken: string }>().csrfToken,
      cookie: `${SESSION_COOKIE}=${login.cookies[0]?.value}`,
    };
    const { id } = (
      await request("POST", "/api/accounts", {
        connectorKind: "imap",
        label: "Live check",
        host,
        port,
        username: user,
        password,
      })
    ).json<AccountView>();
    step("connect");
    const baseline = await waitForSync(null);
    step("first sync");
    await request("POST", `/api/accounts/${id}/refresh`);
    await waitForSync(baseline);
    step("second sync");

    const list = await request("GET", `/api/messages?accountId=${id}`);
    const message = list.json<{ messages: { id: string }[] }>().messages[0];
    if (!message) {
      throw new Error("The mailbox has no message from the last days. Send one to it first.");
    }
    await request("GET", `/api/messages/${message.id}`);
    step("message details");
    await request("DELETE", `/api/accounts/${id}`);
    step("disconnect");
  } finally {
    await worker.stop();
    await app.close();
  }
}

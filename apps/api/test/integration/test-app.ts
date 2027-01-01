import { createHash, generateKeyPairSync, randomBytes, randomUUID, sign } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DEVICE_HEADERS, createLogger, deviceSigningText } from "@inboxrove/core";
import { DestinationPolicy } from "@inboxrove/connector-imap";
import {
  COLLECTIONS,
  decodeInt64,
  type DatabaseConnection,
  type MailAccountDoc,
  type MailMessageDoc,
} from "@inboxrove/db";
import type { FastifyInstance } from "fastify";
import { SESSION_COOKIE, type AppOptions } from "../../src/index.js";

export const ORIGIN = "http://localhost:3000";
export const PASSWORD = "fixture-password-1";
export const ALLOWED_HOST = "imap.example.test";

export const GMAIL_REDIRECT = `${ORIGIN}/api/accounts/oauth/gmail/callback`;
export const PHONE_URL = "https://phone.example.test";

const KEYS = new Map([[1, randomBytes(32)]]);

/** Settings for an app that does not read files or the environment. */
export function testOptions(
  connection: Pick<DatabaseConnection, "client" | "db">,
  overrides: Partial<AppOptions> = {},
): AppOptions {
  return {
    connection,
    readKeys: () => KEYS,
    destinations: new DestinationPolicy({ allowedHosts: [ALLOWED_HOST] }),
    phoneUrl: PHONE_URL,
    gmail: { clientId: "fake-client-id", redirectUri: GMAIL_REDIRECT },
    deletionLedgerPath: join(tmpdir(), `inboxrove-ledger-${randomBytes(8).toString("hex")}.json`),
    sessionSecret: "s".repeat(32),
    ackTokenSecret: "a".repeat(32),
    allowedOrigins: [ORIGIN],
    logger: createLogger({ destination: { write: () => undefined } }),
    ...overrides,
  };
}

/** Signs in and returns the headers for the next requests. */
export async function signIn(app: FastifyInstance): Promise<Record<string, string>> {
  const response = await app.inject({
    method: "POST",
    url: "/api/auth/login",
    headers: { origin: ORIGIN },
    payload: { password: PASSWORD },
  });
  return {
    origin: ORIGIN,
    "x-csrf-token": response.json<{ csrfToken: string }>().csrfToken,
    cookie: `${SESSION_COOKIE}=${response.cookies[0]?.value}`,
  };
}

type Fields<T> = Partial<Omit<T, "owner_id">>;

export function testAccount(ownerId: string, fields: Fields<MailAccountDoc> = {}): MailAccountDoc {
  return {
    id: randomUUID(),
    owner_id: ownerId,
    connector_kind: "imap",
    label: "Fixture",
    lifecycle_state: "active",
    generation: 1,
    fence_revision: 0,
    sync_sequence: decodeInt64("1"),
    ack_sequence: decodeInt64("0"),
    created_at: new Date(),
    ...fields,
  };
}

export function testMessage(
  { id: accountId, owner_id }: MailAccountDoc,
  fields: Fields<MailMessageDoc> = {},
): MailMessageDoc {
  const id = randomUUID();
  return {
    id,
    owner_id,
    account_id: accountId,
    source_epoch: "1",
    source_key: id,
    received_at: new Date(),
    first_observed_at: new Date(),
    from: "sender@example.test",
    to: "alice@example.test",
    subject: "Fixture",
    unread: true,
    first_seen_sequence: decodeInt64("1"),
    ...fields,
  };
}

export async function addMail(
  { db }: Pick<DatabaseConnection, "db">,
  account: MailAccountDoc,
  messages: readonly MailMessageDoc[],
): Promise<void> {
  await db.collection<MailAccountDoc>(COLLECTIONS.mailAccount).insertOne(account);
  await db.collection<MailMessageDoc>(COLLECTIONS.mailMessage).insertMany([...messages]);
}

/** A phone with its own key. `send` signs the request like the app. */
export class TestPhone {
  readonly #keys = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  readonly publicKey = this.#keys.publicKey
    .export({ format: "der", type: "spki" })
    .toString("base64url");
  id = "";

  constructor(
    private readonly app: () => FastifyInstance,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** `headers` must belong to a browser session. */
  async connect(headers: Record<string, string>, name = "My phone") {
    const made = await this.app().inject({
      method: "POST",
      url: "/api/auth/pairing-codes",
      headers,
    });
    const response = await this.app().inject({
      method: "POST",
      url: "/api/auth/devices",
      payload: { code: made.json<{ code: string }>().code, name, publicKey: this.publicKey },
    });
    this.id = response.json<{ id: string }>().id;
    return response;
  }

  headersFor(method: string, url: string, body = "", time = this.now()): Record<string, string> {
    const signed = {
      deviceId: this.id,
      time: String(time.getTime()),
      nonce: randomBytes(18).toString("base64url"),
      bodyHash: createHash("sha256").update(body).digest("base64url"),
    };
    const text = deviceSigningText({ method, url, ...signed });
    return {
      ...(body && { "content-type": "application/json" }),
      [DEVICE_HEADERS.id]: signed.deviceId,
      [DEVICE_HEADERS.time]: signed.time,
      [DEVICE_HEADERS.nonce]: signed.nonce,
      [DEVICE_HEADERS.bodyHash]: signed.bodyHash,
      [DEVICE_HEADERS.signature]: sign("sha256", Buffer.from(text), this.#keys.privateKey).toString(
        "base64url",
      ),
    };
  }

  send(method: "GET" | "POST" | "PATCH" | "DELETE", url: string, payload = "") {
    const headers = this.headersFor(method, url, payload);
    return this.app().inject({ method, url, headers, ...(payload && { payload }) });
  }
}

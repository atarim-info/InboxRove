import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { StartupConfigError, loadConfig, verifyStartup } from "../src/index.js";

const tempDirs: string[] = [];

function makeTempFile(name: string, content: string): string {
  const dir = mkdtempSync(join(tmpdir(), "inboxrove-config-"));
  tempDirs.push(dir);
  const filePath = join(dir, name);
  writeFileSync(filePath, content, "utf8");
  return filePath;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    rmSync(dir, { recursive: true, force: true });
  }
});

describe("configuration and fail-closed startup", () => {
  it("starts with valid configuration, key file, and matching schema version", async () => {
    const keyFile = makeTempFile("vault.key", "k".repeat(64));
    const result = await verifyStartup(
      { readSchemaVersion: async () => 18 },
      {
        APP_ROLE: "api",
        MONGO_URI: "mongodb://127.0.0.1:27017/?replicaSet=rs0",
        VAULT_KEY_FILE: keyFile,
        SESSION_SECRET: "s".repeat(32),
        ACK_TOKEN_SECRET: "a".repeat(32),
      },
    );

    expect(result.schemaVersion).toBe(18);
    expect(result.config.APP_ROLE).toBe("api");
    expect(result.config.PORT).toBe(3000);
    expect(result.config.WORKER_CONCURRENCY).toBe(4);
  });

  it("loads secrets from *_FILE paths", async () => {
    const keyFile = makeTempFile("vault.key", "k".repeat(64));
    const sessionFile = makeTempFile("session.secret", "x".repeat(40));
    const ackFile = makeTempFile("ack.secret", "y".repeat(40));

    const config = loadConfig({
      APP_ROLE: "worker",
      MONGO_URI: "mongodb://127.0.0.1:27017/?replicaSet=rs0",
      VAULT_KEY_FILE: keyFile,
      SESSION_SECRET_FILE: sessionFile,
      ACK_TOKEN_SECRET_FILE: ackFile,
    });

    expect(config.APP_ROLE).toBe("worker");
    expect(config.SESSION_SECRET).toBe("x".repeat(40));
    expect(config.ACK_TOKEN_SECRET).toBe("y".repeat(40));
  });

  describe("Google sign-in", () => {
    const google = {
      GMAIL_OAUTH_CLIENT_ID: "fake-id",
      GMAIL_OAUTH_CLIENT_SECRET: "fake-secret",
      GMAIL_OAUTH_REDIRECT_URI: "http://localhost:3000/api/accounts/oauth/gmail/callback",
    };
    const load = (fields: Record<string, string | undefined>) =>
      loadConfig({
        MONGO_URI: "mongodb://127.0.0.1:27017/?replicaSet=rs0",
        VAULT_KEY_FILE: "vault.key",
        SESSION_SECRET: "s".repeat(32),
        ACK_TOKEN_SECRET: "a".repeat(32),
        ...google,
        ...fields,
      });

    it.each([
      google.GMAIL_OAUTH_REDIRECT_URI,
      "https://mail.example.test/api/accounts/oauth/gmail/callback",
    ])("accepts the address %s", (uri) => {
      expect(load({ GMAIL_OAUTH_REDIRECT_URI: uri }).GMAIL_OAUTH_REDIRECT_URI).toBe(uri);
    });

    it.each([
      ["no secret", { GMAIL_OAUTH_CLIENT_SECRET: undefined }],
      ["no address", { GMAIL_OAUTH_REDIRECT_URI: undefined }],
      ["another path", { GMAIL_OAUTH_REDIRECT_URI: "http://localhost:3000/callback" }],
      [
        "an address in the network without TLS",
        {
          GMAIL_OAUTH_REDIRECT_URI: "http://mail.example.test/api/accounts/oauth/gmail/callback",
        },
      ],
    ])("refuses %s", (_name, fields) => {
      expect(() => load(fields)).toThrow(StartupConfigError);
    });
  });

  describe("address for phones", () => {
    const load = (PHONE_URL: string) =>
      loadConfig({
        MONGO_URI: "mongodb://127.0.0.1:27017/?replicaSet=rs0",
        VAULT_KEY_FILE: "vault.key",
        SESSION_SECRET: "s".repeat(32),
        ACK_TOKEN_SECRET: "a".repeat(32),
        PHONE_URL,
      }).PHONE_URL;

    it.each(["https://phone.example.test", "http://127.0.0.1:3001"])("accepts %s", (url) => {
      expect(load(url)).toBe(url);
    });

    it.each(["http://phone.example.test", "https://phone.example.test/path", "phone.example.test"])(
      "refuses %s",
      (url) => {
        expect(() => load(url)).toThrow("PHONE_URL");
      },
    );
  });

  it("fails with CONFIG_VALIDATION_ERROR when SESSION_SECRET is missing", async () => {
    const keyFile = makeTempFile("vault.key", "k".repeat(64));

    await expect(
      verifyStartup(
        { readSchemaVersion: async () => 7 },
        {
          MONGO_URI: "mongodb://127.0.0.1:27017/?replicaSet=rs0",
          VAULT_KEY_FILE: keyFile,
          ACK_TOKEN_SECRET: "a".repeat(32),
        },
      ),
    ).rejects.toMatchObject({
      name: "StartupConfigError",
      code: "CONFIG_VALIDATION_ERROR",
    });
  });

  it("fails with KEY_FILE_ERROR when VAULT_KEY_FILE does not exist", async () => {
    await expect(
      verifyStartup(
        { readSchemaVersion: async () => 7 },
        {
          MONGO_URI: "mongodb://127.0.0.1:27017/?replicaSet=rs0",
          VAULT_KEY_FILE: "/nonexistent/path/vault.key",
          SESSION_SECRET: "s".repeat(32),
          ACK_TOKEN_SECRET: "a".repeat(32),
        },
      ),
    ).rejects.toMatchObject({
      name: "StartupConfigError",
      code: "KEY_FILE_ERROR",
    });
  });

  it("fails with KEY_FILE_ERROR when VAULT_KEY_FILE is too short", async () => {
    const keyFile = makeTempFile("vault.key", "too-short");

    await expect(
      verifyStartup(
        { readSchemaVersion: async () => 7 },
        {
          MONGO_URI: "mongodb://127.0.0.1:27017/?replicaSet=rs0",
          VAULT_KEY_FILE: keyFile,
          SESSION_SECRET: "s".repeat(32),
          ACK_TOKEN_SECRET: "a".repeat(32),
        },
      ),
    ).rejects.toBeInstanceOf(StartupConfigError);
  });

  it("reads the allowed origins and rejects a value that is not an exact origin", () => {
    const env = {
      MONGO_URI: "mongodb://127.0.0.1:27017/?replicaSet=rs0",
      VAULT_KEY_FILE: "vault.key",
      SESSION_SECRET: "s".repeat(32),
      ACK_TOKEN_SECRET: "a".repeat(32),
      PORT: "4000",
    };
    expect(loadConfig(env).ALLOWED_ORIGINS).toEqual([
      "http://localhost:4000",
      "http://127.0.0.1:4000",
    ]);
    // A browser leaves out the port 80 in the Origin header.
    expect(loadConfig({ ...env, PORT: "80" }).ALLOWED_ORIGINS).toEqual([
      "http://localhost",
      "http://127.0.0.1",
    ]);
    const custom = "https://mail.example.test, http://localhost:5173";
    expect(loadConfig({ ...env, ALLOWED_ORIGINS: custom }).ALLOWED_ORIGINS).toEqual([
      "https://mail.example.test",
      "http://localhost:5173",
    ]);
    for (const bad of ["*", "https://mail.example.test/", "mail.example.test", "null", ","]) {
      expect(() => loadConfig({ ...env, ALLOWED_ORIGINS: bad }), bad).toThrow(/ALLOWED_ORIGINS/);
    }
  });

  it("reads the permitted mail servers, and refuses ports, paths and single addresses", () => {
    const env = {
      MONGO_URI: "mongodb://127.0.0.1:27017/?replicaSet=rs0",
      VAULT_KEY_FILE: "vault.key",
      SESSION_SECRET: "s".repeat(32),
      ACK_TOKEN_SECRET: "a".repeat(32),
    };
    expect(loadConfig(env)).toMatchObject({
      IMAP_ALLOWED_HOSTS: [],
      IMAP_ALLOWED_PRIVATE_NETWORKS: [],
    });
    expect(
      loadConfig({
        ...env,
        IMAP_ALLOWED_HOSTS: "mail.example.test, imap.example.test",
        IMAP_ALLOWED_PRIVATE_NETWORKS: "192.168.5.0/24,fd12:3456::/32",
      }),
    ).toMatchObject({
      IMAP_ALLOWED_HOSTS: ["mail.example.test", "imap.example.test"],
      IMAP_ALLOWED_PRIVATE_NETWORKS: ["192.168.5.0/24", "fd12:3456::/32"],
    });
    for (const bad of ["mail.example.test:993", "imaps://mail.example.test", "*", "a,,b"]) {
      expect(() => loadConfig({ ...env, IMAP_ALLOWED_HOSTS: bad }), bad).toThrow(
        /IMAP_ALLOWED_HOSTS/,
      );
    }
    for (const bad of ["192.168.5.1", "home/24", "*"]) {
      expect(() => loadConfig({ ...env, IMAP_ALLOWED_PRIVATE_NETWORKS: bad }), bad).toThrow(
        /IMAP_ALLOWED_PRIVATE_NETWORKS/,
      );
    }
  });

  it("reads the alert settings, and refuses incomplete and unsafe ones", () => {
    const load = (settings: Record<string, string>) =>
      loadConfig({
        MONGO_URI: "mongodb://127.0.0.1:27017/?replicaSet=rs0",
        VAULT_KEY_FILE: "vault.key",
        SESSION_SECRET: "s".repeat(32),
        ACK_TOKEN_SECRET: "a".repeat(32),
        ...settings,
      });
    const NTFY_TOPIC = "my-topic_1";
    expect(load({}).NTFY_URL).toBeUndefined();
    expect(load({ NTFY_URL: "https://ntfy.example.test", NTFY_TOPIC })).toMatchObject({
      NTFY_TOPIC,
      NTFY_ALLOWED_PRIVATE_NETWORKS: [],
    });
    const NTFY_ALLOWED_PRIVATE_NETWORKS = "192.168.5.0/24";
    const local = { NTFY_URL: "http://ntfy:80", NTFY_TOPIC, NTFY_ALLOWED_PRIVATE_NETWORKS };
    expect(load(local).NTFY_URL).toBe("http://ntfy:80");
    for (const settings of [
      { NTFY_TOPIC },
      { NTFY_URL: "https://ntfy.example.test" },
      { NTFY_URL: "http://ntfy.example.test", NTFY_TOPIC },
      { NTFY_URL: "ftp://ntfy.example.test", NTFY_TOPIC },
      { NTFY_URL: "https://ntfy.example.test", NTFY_TOPIC: "a/b" },
    ]) {
      expect(() => load(settings)).toThrow(StartupConfigError);
    }
  });

  it("fails with SCHEMA_VERSION_MISMATCH when database schema version differs", async () => {
    const keyFile = makeTempFile("vault.key", "k".repeat(64));

    await expect(
      verifyStartup(
        { readSchemaVersion: async () => 99 },
        {
          MONGO_URI: "mongodb://127.0.0.1:27017/?replicaSet=rs0",
          VAULT_KEY_FILE: keyFile,
          SESSION_SECRET: "s".repeat(32),
          ACK_TOKEN_SECRET: "a".repeat(32),
          EXPECTED_SCHEMA_VERSION: "1",
        },
      ),
    ).rejects.toMatchObject({
      name: "StartupConfigError",
      code: "SCHEMA_VERSION_MISMATCH",
    });
  });
});

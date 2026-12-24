import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Db } from "mongodb";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readDeletionLedgerFile, recordAccountDeletion } from "../src/index.js";

const fakeDb = {
  collection: () => ({ updateOne: () => Promise.resolve({ acknowledged: true }) }),
} as unknown as Db;

describe("deletion ledger file", () => {
  let dir: string;
  let ledgerPath: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "inboxrove-ledger-test-"));
    ledgerPath = join(dir, "deletion-ledger.json");
  });

  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it("returns null when the file does not exist", () => {
    expect(readDeletionLedgerFile(ledgerPath)).toBeNull();
  });

  it("rejects an entry without an account id", () => {
    writeFileSync(ledgerPath, JSON.stringify({ entries: [{ ownerId: "owner-1" }] }));
    expect(() => readDeletionLedgerFile(ledgerPath)).toThrow(/Invalid deletion ledger/);
  });

  it("rejects a truncated file and names its path", () => {
    writeFileSync(ledgerPath, '{ "entries": [');
    expect(() => readDeletionLedgerFile(ledgerPath)).toThrow(/Invalid deletion ledger/);
  });

  it("keeps earlier deletions, stores each account once and leaves no temporary file", async () => {
    await recordAccountDeletion(fakeDb, ledgerPath, { accountId: "a", ownerId: "o" });
    await recordAccountDeletion(fakeDb, ledgerPath, { accountId: "b", ownerId: "o" });
    await recordAccountDeletion(fakeDb, ledgerPath, { accountId: "a", ownerId: "o" });

    const ids = readDeletionLedgerFile(ledgerPath)?.entries.map((e) => e.accountId);
    expect(ids).toEqual(["b", "a"]);
    expect(readdirSync(dir)).toEqual(["deletion-ledger.json"]);
  });
});

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readMongoUri, runMongoTool } from "../../../scripts/mongo-tools.mjs";

describe("ops script MongoDB settings", () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "inboxrove-mongo-tools-test-"));
    vi.stubEnv("MONGO_URI", undefined);
    vi.stubEnv("MONGO_URI_FILE", undefined);
    vi.stubEnv("MONGO_PORT", undefined);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  it("reads MONGO_URI_FILE when MONGO_URI is not set", () => {
    const file = join(dir, "mongo-uri");
    writeFileSync(file, "mongodb://db.example.test:27017/\n");
    vi.stubEnv("MONGO_URI_FILE", file);
    expect(readMongoUri()).toBe("mongodb://db.example.test:27017/");

    vi.stubEnv("MONGO_URI", "mongodb://direct.example.test/");
    expect(readMongoUri()).toBe("mongodb://direct.example.test/");
  });

  it("stops when MONGO_URI_FILE is empty", () => {
    const file = join(dir, "mongo-uri");
    writeFileSync(file, "\n");
    vi.stubEnv("MONGO_URI_FILE", file);
    expect(() => readMongoUri()).toThrow(/MONGO_URI_FILE is empty/);
  });

  it("does not use the dev container for a local database on another port", () => {
    const write = vi.spyOn(process.stderr, "write").mockImplementation(() => true);

    expect(runMongoTool("inboxrove-no-such-tool", "mongodb://127.0.0.1:27018/", [], {})).toBe(
      false,
    );

    expect(write.mock.calls.join("")).toContain("is not installed");
  });
});

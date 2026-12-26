import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { loadApiOperations } from "../../../packages/test-kit/src/index.js";
import { API_ERRORS } from "../src/index.js";

describe("docs/api/errors.md", () => {
  it("lists every error code with its status and its retry rule", () => {
    const text = readFileSync(new URL("../../../docs/api/errors.md", import.meta.url), "utf8");
    const rows = [...text.matchAll(/^\| `(\d+)` +\| `(\w+)` +\| (Yes|No) /gm)].map(
      ([, status, code, retry]) => [code, Number(status), retry === "Yes"],
    );
    expect(rows.sort()).toEqual(
      Object.entries(API_ERRORS)
        .map(([code, { status, retryable }]) => [code, status, retryable])
        .sort(),
    );
  });
});

describe("docs/api/openapi.yaml", () => {
  it("permits exactly the error codes of the server", () => {
    const [operation] = loadApiOperations();
    const problems = (code: string) =>
      operation?.checkResponse(500, { code, message: "x", retryable: false, requestId: "1" });
    for (const code of Object.keys(API_ERRORS)) expect(problems(code), code).toEqual([]);
    expect(problems("unknown_code")).not.toEqual([]);
  });
});

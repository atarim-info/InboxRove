import { describe, expect, it } from "vitest";
import { createToken, readToken } from "../src/signed-token.js";

const SECRET = "s".repeat(32);
const token = createToken(SECRET, ["cursor", "owner", null], [1, "a"]);

describe("Signed token", () => {
  it("gives the payload back in the same context", () => {
    expect(readToken(SECRET, ["cursor", "owner", null], token)).toEqual([1, "a"]);
  });

  it.each([
    ["another purpose", ["publication", "owner", null]],
    ["another owner", ["cursor", "other", null]],
    ["another value", ["cursor", "owner", ""]],
    ["values that make the same text together", ["cursor", "own", "er"]],
  ] as const)("refuses %s", (_name, context) => {
    expect(readToken(SECRET, context, token)).toBeUndefined();
  });

  it("refuses another secret and a changed token", () => {
    const [body = "", signature = ""] = token.split(".");
    const otherBody = Buffer.from(JSON.stringify([2, "a"])).toString("base64url");
    expect(readToken("t".repeat(32), ["cursor", "owner", null], token)).toBeUndefined();
    for (const changed of [
      "",
      ".",
      "x",
      body,
      `${body}.`,
      `.${signature}`,
      `${otherBody}.${signature}`,
      `${body}.${signature.slice(1)}`,
      `${token}.x`,
    ]) {
      expect(readToken(SECRET, ["cursor", "owner", null], changed), changed).toBeUndefined();
    }
  });
});

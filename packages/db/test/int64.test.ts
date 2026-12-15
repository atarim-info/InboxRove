import { Long } from "mongodb";
import { describe, expect, it } from "vitest";
import { decodeInt64, encodeInt64 } from "../src/index.js";

describe("Int64 JSON serialization", () => {
  it("preserves precision above Number.MAX_SAFE_INTEGER (2^53)", () => {
    const big = Long.fromString("9007199254740993");
    const encoded = encodeInt64(big);
    expect(encoded).toBe("9007199254740993");

    const json = JSON.stringify({ seq: encoded });
    const parsed = JSON.parse(json) as { seq: string };
    const decoded = decodeInt64(parsed.seq);
    expect(decoded.equals(big)).toBe(true);
    expect(decoded.toString()).toBe("9007199254740993");
  });

  it("encodes bigint and safe integers", () => {
    expect(encodeInt64(42)).toBe("42");
    expect(encodeInt64(9007199254740995n)).toBe("9007199254740995");
  });

  it("rejects unsafe floats, non-numeric strings, and out-of-range Int64", () => {
    expect(() => encodeInt64(Number.MAX_SAFE_INTEGER + 1)).toThrow(RangeError);
    expect(() => decodeInt64("not-a-number")).toThrow(SyntaxError);
    expect(() => decodeInt64("9223372036854775808")).toThrow(RangeError);
  });
});

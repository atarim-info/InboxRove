import * as fc from "fast-check";
import { describe, expect, it } from "vitest";
import { FIXTURE_INTERNAL_DATE, HEADER_FIXTURES } from "../../test-kit/src/index.js";
import { FIELD_LIMITS, normalizeHeaders, type NormalizedHeaders } from "../src/index.js";

const OBSERVED = new Date("2026-11-10T13:00:00Z");

function normalize(raw: Uint8Array | string, internalDate?: Date): NormalizedHeaders {
  const data = typeof raw === "string" ? Buffer.from(raw, "latin1") : raw;
  return normalizeHeaders(data, { internalDate, observedAt: OBSERVED });
}

function expectSafe(result: NormalizedHeaders): void {
  expect(Number.isNaN(result.receivedAt.getTime())).toBe(false);
  for (const [field, limit] of Object.entries(FIELD_LIMITS)) {
    const value = (result as unknown as Record<string, unknown>)[field];
    if (value === undefined) continue;
    expect(typeof value).toBe("string");
    expect((value as string).length).toBeLessThanOrEqual(limit);
    // Cc: control characters. Cs: half of a surrogate pair.
    expect(value).not.toMatch(/[\p{Cc}\p{Cs}]/u);
  }
}

describe("normalizeHeaders", () => {
  it("has a corpus of at least 40 headers", () => {
    expect(HEADER_FIXTURES.length).toBeGreaterThanOrEqual(40);
    expect(new Set(HEADER_FIXTURES.map(({ name }) => name)).size).toBe(HEADER_FIXTURES.length);
  });

  it.each(HEADER_FIXTURES)("reads $name", ({ raw, expected }) => {
    const result = normalize(raw, FIXTURE_INTERNAL_DATE);
    const { date, ...fields } = expected;
    expect(result).toMatchObject(fields);
    if (date !== undefined) {
      const isFallback = date === "fallback";
      expect(result.dateIsFallback).toBe(isFallback);
      expect(result.receivedAt).toEqual(isFallback ? FIXTURE_INTERNAL_DATE : new Date(date));
    }
    expectSafe(result);
  });

  it("has no messageId when the header is missing", () => {
    expect(normalize("Subject: x\r\n\r\n")).not.toHaveProperty("messageId");
  });

  it("uses the Date header when the mail server gives no date", () => {
    const result = normalize("Date: Tue, 10 Nov 2026 12:00:00 +0000\r\n\r\n");
    expect(result.receivedAt).toEqual(new Date("2026-11-10T12:00:00Z"));
    expect(result.dateIsFallback).toBe(false);
  });

  it("uses the first-observed time when there is no valid date", () => {
    for (const internalDate of [undefined, new Date(Number.NaN)]) {
      const result = normalize("Date: never\r\n\r\n", internalDate);
      expect(result.receivedAt).toEqual(OBSERVED);
      expect(result.dateIsFallback).toBe(true);
    }
  });

  it("stays fast with a very large header", () => {
    const start = performance.now();
    for (const unit of ["=?UTF-8?Q?", "=?a", "(", "Date: 1 ", " \t", "=?UTF-8?Q?a?= "]) {
      expectSafe(normalize(`Subject: ${unit.repeat(200_000)}\r\n\r\n`));
      expectSafe(normalize(`Date: ${unit.repeat(200_000)}\r\n\r\n`));
    }
    expect(performance.now() - start).toBeLessThan(2_000);
  });

  it("never throws for random bytes", () => {
    fc.assert(
      fc.property(fc.uint8Array({ maxLength: 2_000 }), (data) => {
        expectSafe(normalize(data));
      }),
      { numRuns: 500 },
    );
  });

  it("never throws for random values in real header fields", () => {
    const name = fc.constantFrom("From", "To", "Subject", "Date", "Message-ID");
    const charset = fc.constantFrom("utf-8", "ISO-2022-JP", "gb18030", "utf-16le", "bad", "hz");
    const word = fc
      .tuple(charset, fc.constantFrom("B", "Q", "b", "q"), fc.string({ unit: "binary-ascii" }))
      .map(([set, encoding, text]) => `=?${set}?${encoding}?${text}?=`);
    const latin1 = fc.uint8Array().map((data) => Buffer.from(data).toString("latin1"));
    const date = fc.string({
      unit: fc.constantFrom(..."0123456789 :,+-()", "Nov", "Tue", "GMT"),
    });
    const line = fc
      .tuple(name, fc.array(fc.oneof(word, latin1, date)))
      .map(([field, parts]) => `${field}: ${parts.join(" ")}\r\n`);
    fc.assert(
      fc.property(fc.array(line, { maxLength: 8 }), fc.option(fc.date()), (lines, internalDate) => {
        expectSafe(normalize(lines.join(""), internalDate ?? undefined));
      }),
      { numRuns: 1_000 },
    );
  });
});

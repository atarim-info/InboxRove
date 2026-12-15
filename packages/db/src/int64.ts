import { Long } from "mongodb";

const INT64_PATTERN = /^-?\d+$/;

export function encodeInt64(value: Long | bigint | number): string {
  if (value instanceof Long) {
    return value.toString();
  }
  if (typeof value === "bigint") {
    return Long.fromBigInt(value).toString();
  }
  if (!Number.isSafeInteger(value)) {
    throw new RangeError(`Unsafe number for Int64 encoding: ${String(value)}`);
  }
  return Long.fromNumber(value).toString();
}

export function decodeInt64(raw: string): Long {
  const trimmed = raw.trim();
  if (!INT64_PATTERN.test(trimmed)) {
    throw new SyntaxError(`Invalid Int64 string: ${raw}`);
  }
  const parsed = Long.fromString(trimmed, false, 10);
  const normalized = trimmed.replace(/^(-?)0+(?=\d)/, "$1");
  if (parsed.toString() !== normalized) {
    throw new RangeError(`Int64 out of range: ${raw}`);
  }
  return parsed;
}

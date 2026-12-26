import { FIELD_LIMITS, type MessageRow } from "./connector.js";

export type NormalizedHeaders = Pick<
  MessageRow,
  "from" | "to" | "subject" | "messageId" | "receivedAt" | "dateIsFallback"
>;

export interface HeaderDates {
  /** The date when the source got the message, for example the IMAP INTERNALDATE. */
  readonly internalDate?: Date | undefined;
  /** The time when InboxRove first saw the message. */
  readonly observedAt: Date;
}

/** The normalizer ignores the bytes after this limit, so that a large header stays cheap. */
const MAX_HEADER_BYTES = 256 * 1024;

const DAY_MS = 86_400_000;

const MONTHS = "jan feb mar apr may jun jul aug sep oct nov dec".split(" ");

/** Hours from UTC of the zone names in RFC 5322. Other names mean UTC. */
const ZONE_HOURS: Readonly<Record<string, number>> = {
  edt: -4,
  est: -5,
  cdt: -5,
  cst: -6,
  mdt: -6,
  mst: -7,
  pdt: -7,
  pst: -8,
};

/** Decodes text with the charset name of the sender. It never throws. */
export function decodeBytes(bytes: Uint8Array, charset: string): string {
  try {
    return new TextDecoder(charset).decode(bytes);
  } catch {
    // TextDecoder does not know this charset.
    return decodeUnknown(bytes);
  }
}

/** Decodes text without a charset name: UTF-8 if the bytes are correct, or Windows-1252. */
function decodeUnknown(bytes: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return new TextDecoder("windows-1252").decode(bytes);
  }
}

function encodedWordBytes(encoding: string, text: string): Buffer {
  if (encoding.toUpperCase() === "B") return Buffer.from(text, "base64");
  const unescaped = text
    .replaceAll("_", " ")
    .replace(/=([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
  return Buffer.from(unescaped, "latin1");
}

/** Decodes a raw header value. Each character of `value` is one byte. */
function decodeValue(value: string): string {
  // RFC 2047: =?charset*language?encoding?text?=
  const encodedWord = /=\?([^?*\s]{1,40})(?:\*[^?\s]{0,40})?\?([bq])\?([^?]*)\?=/gi;
  let output = "";
  let end = 0;
  let pending: { charset: string; chunks: Buffer[] } | undefined;
  const flush = () => {
    if (pending) output += decodeBytes(Buffer.concat(pending.chunks), pending.charset);
    pending = undefined;
  };

  for (const match of value.matchAll(encodedWord)) {
    const [whole, charsetName = "", encoding = "", text = ""] = match;
    const charset = charsetName.toLowerCase();
    const between = value.slice(end, match.index);
    // Spaces between two encoded words are not part of the text. One character can also have
    // its bytes in two words, so join the bytes of the same charset before the decoding.
    if (!pending || between.trim() !== "") {
      flush();
      output += decodeUnknown(Buffer.from(between, "latin1"));
    } else if (pending.charset !== charset) {
      flush();
    }
    pending ??= { charset, chunks: [] };
    pending.chunks.push(encodedWordBytes(encoding, text));
    end = match.index + whole.length;
  }
  flush();
  return output + decodeUnknown(Buffer.from(value.slice(end), "latin1"));
}

/** Makes safe text for one line: no control characters, no direction overrides, and a limit. */
export function cleanText(text: string, limit: number): string {
  return (
    text
      // These characters can show the text in a different order, for example a false file name.
      .replace(/[\u202A-\u202E\u2066-\u2069]/g, "")
      .replace(/[\s\p{Cc}]+/gu, " ")
      .trim()
      .slice(0, limit)
      // The cut can leave half of a surrogate pair.
      .replace(/\p{Cs}/gu, "")
      .trim()
  );
}

/** Returns the first raw value of each field, with the folded lines joined. Names are lowercase. */
export function readHeaderFields(raw: Uint8Array): Map<string, string> {
  const text = Buffer.from(raw.subarray(0, MAX_HEADER_BYTES)).toString("latin1");
  const fields = new Map<string, string>();
  let name: string | undefined;
  let parts: string[] = [];
  const store = () => {
    if (name !== undefined && !fields.has(name)) fields.set(name, parts.join(" "));
    name = undefined;
  };
  for (const line of text.split(/\r?\n/)) {
    // An empty line is the end of the header.
    if (line === "") break;
    if (line.startsWith(" ") || line.startsWith("\t")) {
      parts.push(line.trim());
      continue;
    }
    store();
    const colon = line.indexOf(":");
    if (colon <= 0) continue;
    name = line.slice(0, colon).trim().toLowerCase();
    parts = [line.slice(colon + 1).trim()];
  }
  store();
  return fields;
}

/** Reads an RFC 5322 date. `Date.parse` is not strict: it accepts much text that is no date. */
function parseDate(value: string): Date | undefined {
  // A correct date is short. The limit also keeps the regular expressions fast.
  const text = value
    .slice(0, 100)
    .replace(/\([^()]*\)/g, " ")
    .trim();
  const match =
    /^(?:[a-z]{3,9},? +)?(\d{1,2}) +([a-z]{3}) +(\d{4}|\d{2}) +(\d{1,2}):(\d{2})(?::(\d{2}))?(?: +([+-]\d{4}|[a-z]{1,5}))?$/i.exec(
      text,
    );
  if (!match) return undefined;
  const [, day = "", monthName = "", yearText = "", hour = "", minute = "", second = "0"] = match;
  const zone = match[7] ?? "";
  const month = MONTHS.indexOf(monthName.toLowerCase());
  if (month < 0 || Number(hour) > 23 || Number(minute) > 59 || Number(second) > 60) {
    return undefined;
  }
  // RFC 5322, section 4.3: two digits below 50 mean 20xx, and the others mean 19xx.
  const shortYear = yearText.length === 2 ? (Number(yearText) < 50 ? 2000 : 1900) : 0;
  const year = Number(yearText) + shortYear;
  const local = new Date(
    Date.UTC(year, month, Number(day), Number(hour), Number(minute), Number(second)),
  );
  // Date.UTC changes 31 November to 1 December. That day does not exist, so refuse it.
  if (new Date(Date.UTC(year, month, Number(day))).getUTCDate() !== Number(day)) return undefined;

  let offsetMinutes = (ZONE_HOURS[zone.toLowerCase()] ?? 0) * 60;
  if (/^[+-]/.test(zone)) {
    const size = Number(zone.slice(1, 3)) * 60 + Number(zone.slice(3, 5));
    offsetMinutes = zone.startsWith("-") ? -size : size;
  }
  return new Date(local.getTime() - offsetMinutes * 60_000);
}

function isValid(date: Date | undefined): date is Date {
  return date !== undefined && !Number.isNaN(date.getTime());
}

function chooseDate(header: string, { internalDate, observedAt }: HeaderDates) {
  const headerDate = parseDate(header);
  const sourceDate = isValid(internalDate) ? internalDate : undefined;
  // The sender writes the Date header, so it can be false. A false date would keep a message
  // at the top of the list, or hide it below the 30-day window. So it must agree with the source.
  const reference = sourceDate ?? observedAt;
  if (headerDate && Math.abs(headerDate.getTime() - reference.getTime()) <= DAY_MS) {
    return { receivedAt: headerDate, dateIsFallback: false };
  }
  return { receivedAt: reference, dateIsFallback: true };
}

/**
 * Makes safe display fields from a raw header block. It never throws: a defective field gives
 * readable text or an empty string.
 */
export function normalizeHeaders(raw: Uint8Array, dates: HeaderDates): NormalizedHeaders {
  const fields = readHeaderFields(raw);
  const field = (name: string, limit: number) =>
    cleanText(decodeValue(fields.get(name) ?? ""), limit);
  const messageId = field("message-id", FIELD_LIMITS.messageId);
  return {
    from: field("from", FIELD_LIMITS.from),
    to: field("to", FIELD_LIMITS.to),
    subject: field("subject", FIELD_LIMITS.subject),
    ...(messageId === "" ? {} : { messageId }),
    ...chooseDate(fields.get("date") ?? "", dates),
  };
}

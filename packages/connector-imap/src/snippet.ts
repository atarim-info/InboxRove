import {
  FIELD_LIMITS,
  cleanText,
  decodeBytes,
  readHeaderFields,
} from "@inboxrove/connector-contract";

/** A multipart can be inside another multipart. Real messages have a small depth. */
const MAX_DEPTH = 4;

const ENTITIES: Readonly<Record<string, string>> = {
  amp: "&",
  apos: "'",
  gt: ">",
  lt: "<",
  nbsp: " ",
  quot: '"',
  zwnj: "",
};

interface FoundText {
  readonly kind: "plain" | "html";
  readonly text: string;
}

/**
 * Makes a short plain text from the first bytes of a message. The bytes can stop anywhere, so
 * each step accepts text without an end. Returns undefined if there is no readable text.
 */
export function extractSnippet(headers: Uint8Array, body: Uint8Array): string | undefined {
  const found = findText(headers, Buffer.from(body).toString("latin1"), 0);
  if (!found) return undefined;
  const text = found.kind === "html" ? htmlToText(found.text) : found.text;
  return cleanText(text, FIELD_LIMITS.snippet) || undefined;
}

/** In `body`, each character is one byte. */
function findText(headers: Uint8Array, body: string, depth: number): FoundText | undefined {
  const fields = readHeaderFields(headers);
  const contentType = fields.get("content-type") ?? "text/plain";
  const type = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  if (/^\s*attachment/i.test(fields.get("content-disposition") ?? "")) return undefined;

  if (type.startsWith("multipart/")) {
    const boundary = parameter(contentType, "boundary");
    return boundary && depth < MAX_DEPTH ? findInParts(body, boundary, depth) : undefined;
  }
  if (type !== "text/plain" && type !== "text/html") return undefined;
  const bytes = decodeTransfer(body, fields.get("content-transfer-encoding") ?? "");
  const text = decodeText(bytes, parameter(contentType, "charset")?.toLowerCase());
  return { kind: type === "text/html" ? "html" : "plain", text };
}

function findInParts(body: string, boundary: string, depth: number): FoundText | undefined {
  let html: FoundText | undefined;
  // The first item is the text before the first part.
  for (const section of `\r\n${body}`.split(`\r\n--${boundary}`).slice(1)) {
    if (section.startsWith("--")) break;
    const lineEnd = section.indexOf("\r\n");
    if (lineEnd < 0) break;
    const part = section.slice(lineEnd);
    const headerEnd = part.indexOf("\r\n\r\n");
    if (headerEnd < 0) break;
    const headers = Buffer.from(part.slice(2, headerEnd + 2), "latin1");
    const found = findText(headers, part.slice(headerEnd + 4), depth + 1);
    if (found?.kind === "plain") return found;
    html ??= found;
  }
  return html;
}

function parameter(value: string, name: string): string | undefined {
  const match = new RegExp(`;\\s*${name}\\s*=\\s*(?:"([^"]*)"|([^;\\s]+))`, "i").exec(value);
  return match?.[1] ?? match?.[2];
}

function decodeTransfer(body: string, encoding: string): Buffer {
  switch (encoding.trim().toLowerCase()) {
    case "base64":
      return Buffer.from(body, "base64");
    case "quoted-printable": {
      const text = body
        .replace(/=[ \t]*\r?\n/g, "")
        // The limit can cut the last code.
        .replace(/=[0-9a-f]?$/i, "")
        .replace(/=([0-9a-f]{2})/gi, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
      return Buffer.from(text, "latin1");
    }
    default:
      return Buffer.from(body, "latin1");
  }
}

function decodeText(bytes: Uint8Array, charset = "us-ascii"): string {
  if (["us-ascii", "ascii", "utf-8", "utf8"].includes(charset)) {
    try {
      // With `stream`, an incomplete character at the end is not an error.
      return new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: true });
    } catch {
      return decodeBytes(bytes, charset);
    }
  }
  return decodeBytes(bytes, charset);
}

/** The result is for display as plain text only. It is not safe as HTML. */
function htmlToText(html: string): string {
  return html
    .replace(/<!--[\s\S]*?(?:-->|$)/g, " ")
    .replace(/<(head|style|script|title)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, " ")
    .replace(/<[^>]*(?:>|$)/g, " ")
    .replace(/&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z]{2,8}));/gi, (whole, decimal, hex, name) => {
      if (name) return ENTITIES[String(name).toLowerCase()] ?? whole;
      const code = decimal ? Number(decimal) : parseInt(String(hex), 16);
      return code <= 0x10ffff ? String.fromCodePoint(code) : " ";
    });
}

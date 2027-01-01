import {
  FIELD_LIMITS,
  MAX_PART_DEPTH,
  cleanText,
  decodePartText,
  headerParameter,
  htmlToText,
  readHeaderFields,
  type MailPart,
} from "@inboxrove/connector-contract";

/**
 * Makes a short plain text from the first bytes of a message. The bytes can stop anywhere, so
 * each step accepts text without an end. Returns undefined if there is no readable text.
 */
export function extractSnippet(headers: Uint8Array, body: Uint8Array): string | undefined {
  const texts = textParts(parseMessage(headers, body));
  const plain = texts.filter(({ type }) => type === "text/plain");
  const html = texts.filter(({ type }) => type === "text/html");
  // Some senders add a plain text part that is empty.
  for (const part of [...plain, ...html]) {
    const text = part.type === "text/html" ? htmlToText(part.read()) : part.read();
    const snippet = cleanText(text, FIELD_LIMITS.snippet);
    if (snippet) return snippet;
  }
  return undefined;
}

function textParts(part: MailPart): MailPart[] {
  if (part.isAttachment) return [];
  if (part.type.startsWith("multipart/")) return part.parts.flatMap(textParts);
  return part.type === "text/plain" || part.type === "text/html" ? [part] : [];
}

/** `isCut` is true when `body` is only the start of the message. */
export function parseMessage(headers: Uint8Array, body: Uint8Array, isCut = false): MailPart {
  // Some servers end the lines with LF only.
  const text = Buffer.from(body).toString("latin1").replace(/\r?\n/g, "\r\n");
  return parsePart(headers, text, isCut, 0);
}

/** For the log: the types of the message and its parts. The sender can write anything there. */
export function partTypes(part: MailPart): string[] {
  const type = /^[a-z]{1,20}\/[a-z0-9.+-]{1,60}$/.test(part.type) ? part.type : "other";
  return [type, ...part.parts.flatMap(partTypes)].slice(0, 20);
}

/** In `body`, each character is one byte. */
function parsePart(headers: Uint8Array, body: string, isCut: boolean, depth: number): MailPart {
  const fields = readHeaderFields(headers);
  const contentType = fields.get("content-type") ?? "text/plain";
  const type = contentType.split(";")[0]?.trim().toLowerCase() ?? "";
  const isMultipart = type.startsWith("multipart/") && depth < MAX_PART_DEPTH;
  const split = (boundary: string | undefined) =>
    boundary ? splitParts(body, boundary, isCut, depth) : [];
  let parts = isMultipart ? split(headerParameter(contentType, "boundary")) : [];
  if (isMultipart && parts.length === 0) parts = split(findBoundary(body));
  return {
    type,
    isAttachment: /^\s*attachment/i.test(fields.get("content-disposition") ?? ""),
    parts,
    isCut,
    read: () =>
      decodePartText(
        decodeTransfer(body, fields.get("content-transfer-encoding") ?? ""),
        headerParameter(contentType, "charset")?.toLowerCase(),
      ),
  };
}

/** True if the type is a multipart and the header does not tell how its parts are separated. */
export function lacksBoundary(headers: Uint8Array): boolean {
  const contentType = readHeaderFields(headers).get("content-type") ?? "";
  return /^multipart\//i.test(contentType) && !headerParameter(contentType, "boundary");
}

/**
 * Some servers leave the separator of the parts out of the header fields. Then the first line that
 * looks like a separator gives it: two hyphens, and a content header on the next line. RFC 2046
 * permits 70 characters.
 */
function findBoundary(body: string): string | undefined {
  return /(?:^|\r\n)--([^\r\n]{0,69}[^\r\n \t])[ \t]*\r\nContent-[a-z-]{1,40}:/i.exec(body)?.[1];
}

function splitParts(body: string, boundary: string, isCut: boolean, depth: number): MailPart[] {
  const parts: MailPart[] = [];
  const sections = `\r\n${body}`.split(`\r\n--${boundary}`);
  // The first item is the text before the first part.
  for (const [index, section] of sections.entries()) {
    if (index === 0) continue;
    if (section.startsWith("--")) break;
    const lineEnd = section.indexOf("\r\n");
    if (lineEnd < 0) break;
    const part = section.slice(lineEnd);
    const headerEnd = part.indexOf("\r\n\r\n");
    if (headerEnd < 0) break;
    const headers = Buffer.from(part.slice(2, headerEnd + 2), "latin1");
    const isLast = index === sections.length - 1;
    parts.push(parsePart(headers, part.slice(headerEnd + 4), isCut && isLast, depth + 1));
  }
  return parts;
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

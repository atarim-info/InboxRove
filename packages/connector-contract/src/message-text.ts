import { decodeBytes } from "./headers.js";

/** The largest length of a full text, in UTF-16 code units. */
export const TEXT_LIMIT = 200_000;

/** A multipart can be inside another multipart. Real messages have a small depth. */
export const MAX_PART_DEPTH = 4;

/** The readable text of one message. It is not safe as HTML. */
export interface MessageText {
  /** Empty if the message has no readable text, for example only a picture. */
  readonly text: string;
  /** True when the message has more text than InboxRove reads. */
  readonly isCut: boolean;
}

/** One part of a message. A connector makes it from the format of its provider. */
export interface MailPart {
  /** The content type in lowercase, without parameters. */
  readonly type: string;
  readonly isAttachment: boolean;
  /** Only a multipart has parts. */
  readonly parts: readonly MailPart[];
  /** True when the provider gave only the start of this part. */
  readonly isCut?: boolean;
  /** Decodes the text of this part. */
  read(): string;
}

/** The entity names of the characters 160 to 255, in this order. */
const LATIN_NAMES =
  "nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn " +
  "sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave " +
  "Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml " +
  "ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN " +
  "szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute " +
  "icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml " +
  "yacute thorn yuml";

const ENTITIES: ReadonlyMap<string, string> = new Map([
  ...LATIN_NAMES.split(" ").map((name, index) => [name, String.fromCharCode(160 + index)] as const),
  ["nbsp", " "],
  ["amp", "&"],
  ["apos", "'"],
  ["gt", ">"],
  ["lt", "<"],
  ["quot", '"'],
  ["bull", "•"],
  ["euro", "€"],
  ["hellip", "…"],
  ["larr", "←"],
  ["ldquo", "“"],
  ["lsquo", "‘"],
  ["mdash", "—"],
  ["ndash", "–"],
  ["rarr", "→"],
  ["rdquo", "”"],
  ["rsquo", "’"],
  ["trade", "™"],
  ["zwj", ""],
  ["zwnj", ""],
]);

function decodeEntities(text: string): string {
  return text.replace(
    /&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|([a-z][a-z0-9]{1,7}));/gi,
    (whole: string, decimal?: string, hex?: string, name?: string) => {
      if (name) return ENTITIES.get(name) ?? ENTITIES.get(name.toLowerCase()) ?? whole;
      const code = decimal ? Number(decimal) : parseInt(String(hex), 16);
      return code <= 0x10ffff ? String.fromCodePoint(code) : " ";
    },
  );
}

const withoutHiddenCode = (html: string): string =>
  html
    .replace(/<!--[\s\S]*?(?:-->|$)/g, " ")
    .replace(/<(head|style|script|title)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, " ");

/** Gives text without lines, for a snippet. It is for display as plain text only. */
export function htmlToText(html: string): string {
  return decodeEntities(withoutHiddenCode(html).replace(/<[^>]*(?:>|$)/g, " "));
}

// These two private characters mark the borders of HTML blocks. The input loses them first.
const BLOCK = "\uE000";
const PARAGRAPH = "\uE001";

/** Gives text with the lines that a browser shows. It is for display as plain text only. */
function htmlToLines(html: string): string {
  const marked = withoutHiddenCode(html.replace(/[\uE000\uE001]/g, ""))
    .replace(/<pre\b[\s\S]*?(?:<\/pre\s*>|$)/gi, (block) => block.replace(/\r?\n/g, "<br>"))
    .replace(/\s+/g, " ")
    .replace(/<br\b[^>]*>/gi, "\n")
    .replace(/<li\b[^>]*>/gi, `${BLOCK}• `)
    .replace(/<\/?(?:p|h[1-6]|ul|ol|dl|blockquote|pre|hr)\b[^>]*>/gi, PARAGRAPH)
    .replace(
      /<\/?(?:address|article|aside|center|dd|div|dt|footer|form|header|main|nav|section|table|tr)\b[^>]*>/gi,
      BLOCK,
    )
    .replace(/<\/t[dh]\s*>/gi, " ")
    .replace(/<[^>]*(?:>|$)/g, "");
  const lines = marked.replace(/[ \n\uE000\uE001]+/g, (space) => {
    if (!/[\n\uE000\uE001]/.test(space)) return " ";
    // `text<br></div>` is one new line, but `<div><br></div>` is an empty line.
    return /\uE001|[\n\uE000][^\n]*\n/.test(space) ? "\n\n" : "\n";
  });
  return decodeEntities(lines.trim());
}

/** Makes safe text that keeps its lines: no control characters and no direction overrides. */
function cleanLines(text: string): string {
  return (
    text
      .replace(/\r\n?/g, "\n")
      .replace(/[\u202A-\u202E\u2066-\u2069]/g, "")
      // Newsletters use these invisible characters to fill the preview of a mail program.
      .replace(/\u00AD|\u034F|\u200B|\u2060|\uFEFF/g, "")
      .replace(/[^\P{Cc}\n\t]/gu, "")
      .replace(/\p{Cs}/gu, "")
      .split("\n")
      .map((line) => line.trimEnd())
      .join("\n")
      .replace(/\n{3,}/g, "\n\n")
      .replace(/^\n+/, "")
      .trimEnd()
  );
}

interface FoundText {
  readonly kind: "plain" | "html";
  readonly text: string;
  readonly isCut: boolean;
}

/** A plain text below this length can be only a note such as "Open this in a browser". */
const SHORT_NOTE = 400;

function choose(found: readonly FoundText[]): FoundText | undefined {
  const plain = found.find(({ kind }) => kind === "plain");
  const html = found.find(({ kind }) => kind === "html");
  if (!plain || !html) return plain ?? html;
  const isNote = plain.text.length < SHORT_NOTE && html.text.length > 5 * plain.text.length;
  return isNote ? html : plain;
}

function findText(part: MailPart, depth: number): FoundText | undefined {
  if (part.isAttachment) return undefined;
  if (part.type.startsWith("multipart/")) {
    if (depth >= MAX_PART_DEPTH) return undefined;
    const found = part.parts.flatMap((item) => findText(item, depth + 1) ?? []);
    if (part.type === "multipart/alternative") return choose(found);
    if (found.length === 0) return undefined;
    return {
      kind: found.some(({ kind }) => kind === "html") ? "html" : "plain",
      text: found.map(({ text }) => text).join("\n\n"),
      isCut: found.some(({ isCut }) => isCut),
    };
  }
  if (part.type !== "text/plain" && part.type !== "text/html") return undefined;
  const isHtml = part.type === "text/html";
  const text = cleanLines(isHtml ? htmlToLines(part.read()) : part.read());
  return text === ""
    ? undefined
    : { kind: isHtml ? "html" : "plain", text, isCut: part.isCut ?? false };
}

/** Finds the text that a mail program shows, without attachments. */
export function readMessageText(message: MailPart): MessageText {
  const found = findText(message, 0);
  if (!found) return { text: "", isCut: false };
  const { text } = found;
  return {
    // The cut can leave half of a surrogate pair.
    text: text.slice(0, TEXT_LIMIT).replace(/\p{Cs}/gu, ""),
    isCut: found.isCut || text.length > TEXT_LIMIT,
  };
}

/** Decodes the text of a part. A text that ends in the middle of a character is no error. */
export function decodePartText(bytes: Uint8Array, charset = "us-ascii"): string {
  if (["us-ascii", "ascii", "utf-8", "utf8"].includes(charset)) {
    return decodeUtf8(bytes) ?? decodeBytes(bytes, charset);
  }
  return decodeBytes(bytes, charset);
}

/** Returns undefined if the bytes are not UTF-8. */
export function decodeUtf8(bytes: Uint8Array): string | undefined {
  try {
    // With `stream`, an incomplete character at the end is not an error.
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: true });
  } catch {
    return undefined;
  }
}

/** Reads a parameter of a header value, for example `charset` of a content type. */
export function headerParameter(value: string, name: string): string | undefined {
  const match = new RegExp(`;\\s*${name}\\s*=\\s*(?:"([^"]*)"|([^;\\s]+))`, "i").exec(value);
  return match?.[1] ?? match?.[2];
}

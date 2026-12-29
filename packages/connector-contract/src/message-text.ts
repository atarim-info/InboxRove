import { decodeBytes } from "./headers.js";

/** The largest length of a full text, in UTF-16 code units. */
export const TEXT_LIMIT = 200_000;

/** A multipart can be inside another multipart. Real messages have a small depth. */
export const MAX_PART_DEPTH = 4;

/** More links than this stay plain text. */
const LINK_LIMIT = 1_000;
const URL_LIMIT = 4_096;

/** A web address for a part of the text, as positions in UTF-16 code units. */
export interface TextLink {
  readonly start: number;
  readonly end: number;
  /** Always `http:` or `https:`. */
  readonly url: string;
}

/** The readable text of one message. It is not safe as HTML. */
export interface MessageText {
  /** Empty if the message has no readable text, for example only a picture. */
  readonly text: string;
  /** True when the message has more text than InboxRove reads. */
  readonly isCut: boolean;
  /** In the order of the text, and without an overlap. */
  readonly links: readonly TextLink[];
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
      // The marks of this file must not come from the message.
      const isMark = code >= 0xe000 && code <= 0xe003;
      return code <= 0x10ffff && !isMark ? String.fromCodePoint(code) : " ";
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

// These private characters mark the borders of HTML blocks and of links. The input loses them
// first. The addresses of the links are in a list, in the same order.
const BLOCK = "\uE000";
const PARAGRAPH = "\uE001";
const LINK = "\uE002";
const LINK_END = "\uE003";
const MARKS = /[\uE000-\uE003]/g;

/** Returns undefined for each address that a click must not open. */
function safeUrl(address: string): string | undefined {
  if (address.length > URL_LIMIT) return undefined;
  try {
    const { protocol, username, password, href } = new URL(address.trim());
    const isWeb = protocol === "http:" || protocol === "https:";
    // `https://bank.test@other.test` opens other.test. No honest mail needs this form.
    return isWeb && username === "" && password === "" ? href : undefined;
  } catch {
    return undefined;
  }
}

function attribute(attributes: string, name: string): string {
  const pattern = `(?:^|[\\s"'])${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s"']+))`;
  const match = new RegExp(pattern, "i").exec(attributes);
  return decodeEntities(match?.[1] ?? match?.[2] ?? match?.[3] ?? "");
}

const isBlank = (html: string): boolean =>
  cleanLines(decodeEntities(html.replace(/<[^>]*(?:>|$)/g, ""))).trim() === "";

/** Puts marks around the text of each link, and adds its address to `urls`. */
function markLinks(html: string, urls: string[]): string {
  return html.replace(
    /<a\b([^<>]*)>([\s\S]*?)(?:<\/a\s*>|(?=<a\b)|$)/gi,
    (whole: string, attributes: string, content: string) => {
      const url = /<\/a\s*>$/i.test(whole) ? safeUrl(attribute(attributes, "href")) : undefined;
      if (!url) return content;
      // A button can be only a picture. Then its description is the text.
      const picture = isBlank(content) ? /<img\b([^<>]*)>/i.exec(content)?.[1] : undefined;
      const label = picture === undefined ? content : escapeHtml(attribute(picture, "alt"));
      if (isBlank(label)) return content;
      urls.push(url);
      return `${LINK}${label}${LINK_END}`;
    },
  );
}

const escapeHtml = (text: string): string => text.replace(/&/g, "&amp;").replace(/</g, "&lt;");

/**
 * Gives text with the lines that a browser shows. It is for display as plain text only. The marks
 * of the links stay in the text.
 */
function htmlToLines(html: string, urls: string[]): string {
  const marked = markLinks(withoutHiddenCode(html.replace(MARKS, "")), urls)
    .replace(/<pre\b[\s\S]*?(?:<\/pre\s*>|$)/gi, (block) => block.replace(/\r?\n/g, "<br>"))
    .replace(/\s+/g, " ")
    .replace(/<br\b[^<>]*>/gi, "\n")
    .replace(/<li\b[^<>]*>/gi, `${BLOCK}• `)
    .replace(/<\/?(?:p|h[1-6]|ul|ol|dl|blockquote|pre|hr)\b[^<>]*>/gi, PARAGRAPH)
    .replace(
      /<\/?(?:address|article|aside|center|dd|div|dt|footer|form|header|main|nav|section|table|tr)\b[^<>]*>/gi,
      BLOCK,
    )
    .replace(/<\/t[dh]\s*>/gi, " ")
    .replace(/<[^>]*(?:>|$)/g, "");
  const lines = marked.replace(/[ \n\uE000-\uE003]+/g, (run) => {
    const space = run.replace(/[\uE002\uE003]/g, "");
    // The spaces around the text of a link are not part of the link.
    const ends = run.replace(/[^\uE003]/g, "");
    const starts = run.replace(/[^\uE002]/g, "");
    return ends + collapse(space) + starts;
  });
  return decodeEntities(lines.trim());
}

function collapse(space: string): string {
  if (!/[\n\uE000\uE001]/.test(space)) return space && " ";
  // `text<br></div>` is one new line, but `<div><br></div>` is an empty line.
  return /\uE001|[\n\uE000][^\n]*\n/.test(space) ? "\n\n" : "\n";
}

/** Takes the marks out of the text. */
function readLinks(marked: string, urls: readonly string[]) {
  const links: TextLink[] = [];
  let text = "";
  let start = 0;
  let count = 0;
  for (const piece of marked.split(/([\uE002\uE003])/)) {
    if (piece === LINK) {
      start = text.length;
    } else if (piece === LINK_END) {
      const url = urls[count];
      count += 1;
      if (url !== undefined && text.length > start) links.push({ start, end: text.length, url });
    } else {
      text += piece;
    }
  }
  return { text, links };
}

/** Finds the addresses that the sender wrote in the text, outside the links of the HTML. */
function addWrittenLinks(text: string, links: readonly TextLink[]): TextLink[] {
  const result = [...links];
  let next = 0;
  for (const match of text.matchAll(/\b(?:https?:\/\/|www\.)[^\s<>"“”]+/gi)) {
    const start = match.index;
    const address = withoutPunctuation(match[0]);
    const end = start + address.length;
    while ((links[next]?.end ?? Infinity) <= start) next += 1;
    if ((links[next]?.start ?? Infinity) < end) continue;
    const url = safeUrl(/^www\./i.test(address) ? `https://${address}` : address);
    if (url) result.push({ start, end, url });
  }
  return result.sort((a, b) => a.start - b.start).slice(0, LINK_LIMIT);
}

/** The point at the end of a sentence is not part of the address. */
function withoutPunctuation(address: string): string {
  let end = address.length;
  while (end > 0 && /[.,;:!?'’*_\])}]/.test(address.charAt(end - 1))) {
    const isClosing = address.charAt(end - 1) === ")" && address.slice(0, end).includes("(");
    if (isClosing) break;
    end -= 1;
  }
  return address.slice(0, end);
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
  readonly links: readonly TextLink[];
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

function join(first: FoundText, second: FoundText): FoundText {
  const text = `${first.text}\n\n`;
  const move = (link: TextLink): TextLink => ({
    ...link,
    start: link.start + text.length,
    end: link.end + text.length,
  });
  return {
    kind: first.kind === "html" ? "html" : second.kind,
    text: text + second.text,
    isCut: first.isCut || second.isCut,
    links: [...first.links, ...second.links.map(move)],
  };
}

function findText(part: MailPart, depth: number): FoundText | undefined {
  if (part.isAttachment) return undefined;
  if (part.type.startsWith("multipart/")) {
    if (depth >= MAX_PART_DEPTH) return undefined;
    const found = part.parts.flatMap((item) => findText(item, depth + 1) ?? []);
    if (part.type === "multipart/alternative") return choose(found);
    if (found.length === 0) return undefined;
    return found.reduce(join);
  }
  if (part.type !== "text/plain" && part.type !== "text/html") return undefined;
  const isHtml = part.type === "text/html";
  const urls: string[] = [];
  const lines = isHtml ? htmlToLines(part.read(), urls) : part.read().replace(MARKS, "");
  const { text, links } = readLinks(cleanLines(lines), urls);
  if (text === "") return undefined;
  const kind = isHtml ? "html" : "plain";
  return { kind, text, isCut: part.isCut ?? false, links: addWrittenLinks(text, links) };
}

/** Finds the text that a mail program shows, without attachments. */
export function readMessageText(message: MailPart): MessageText {
  const found = findText(message, 0);
  if (!found) return { text: "", isCut: false, links: [] };
  const { text } = found;
  return {
    // The cut can leave half of a surrogate pair.
    text: text.slice(0, TEXT_LIMIT).replace(/\p{Cs}/gu, ""),
    isCut: found.isCut || text.length > TEXT_LIMIT,
    links: found.links.filter(({ end }) => end < TEXT_LIMIT).slice(0, LINK_LIMIT),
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

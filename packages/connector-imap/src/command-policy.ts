/**
 * The read-only IMAP list from AGENTS.md, in code. A command that is not here is forbidden.
 * Ask the owner before you add one.
 */

/** The error text has no arguments, because they can contain a password or an address. */
export class ForbiddenCommandError extends Error {
  override readonly name = "ForbiddenCommandError";

  constructor(command: string) {
    super(`The IMAP command guard refused a command: ${command}`);
  }
}

/** These commands cannot change a mailbox, so any arguments are permitted. */
const ANY_ARGUMENTS = new Set([
  "CAPABILITY",
  "ID",
  "LOGIN",
  "AUTHENTICATE",
  "ENABLE",
  "NAMESPACE",
  "EXAMINE",
  "STATUS",
  "UID SEARCH",
  "NOOP",
  "LOGOUT",
]);

const PLAIN_FETCH_ITEMS = new Set([
  "FLAGS",
  "INTERNALDATE",
  "RFC822.SIZE",
  "UID",
  "ENVELOPE",
  "X-GM-MSGID",
]);

const SNIPPET_SECTIONS = new Set(["TEXT", "1"]);
const SNIPPET_RANGE = "0.2048";
/** The most bytes for the snippet of a message whose first 2,048 bytes show no words. */
export const LONG_SNIPPET_BYTES = 32_768;
const LONG_SNIPPET_ITEM = `BODY.PEEK[TEXT]<0.${LONG_SNIPPET_BYTES}>`;
/** The most bytes of the full text. A command with this range can read only one message. */
export const FULL_TEXT_BYTES = 524_288;
const FULL_TEXT_ITEM = `BODY.PEEK[TEXT]<0.${FULL_TEXT_BYTES}>`;

type Atom = Readonly<Record<string, unknown>>;

function isAtom(value: unknown): value is Atom & { readonly value: string } {
  return (
    typeof value === "object" &&
    value !== null &&
    "value" in value &&
    typeof value.value === "string"
  );
}

/** A line break in an argument could start a second command that the guard does not see. */
function hasLineBreak(value: unknown): boolean {
  if (typeof value === "string") return /[\r\n\0]/.test(value);
  if (Buffer.isBuffer(value)) return hasLineBreak(value.toString("latin1"));
  if (typeof value !== "object" || value === null) return false;
  return Object.values(value).some(hasLineBreak);
}

/** Returns the text of a permitted fetch item, or undefined for a forbidden one. */
function fetchItemText(item: unknown): string | undefined {
  if (!isAtom(item)) return undefined;
  const name = item.value.toUpperCase();
  const { section, partial } = item;
  if (PLAIN_FETCH_ITEMS.has(name)) {
    return section === undefined && partial === undefined ? name : undefined;
  }
  if (name !== "BODY.PEEK" || !Array.isArray(section) || !isAtom(section[0])) return undefined;

  const part = section[0].value.toUpperCase();
  const fields: unknown = section[1];
  if (part === "HEADER.FIELDS" && section.length === 2 && partial === undefined) {
    if (!Array.isArray(fields) || fields.length === 0 || !fields.every(isAtom)) return undefined;
    const names = fields.map((field) => field.value.toUpperCase());
    if (!names.every((field) => /^[A-Z0-9-]+$/.test(field))) return undefined;
    return `BODY.PEEK[HEADER.FIELDS (${names.join(" ")})]`;
  }
  if (SNIPPET_SECTIONS.has(part) && section.length === 1 && Array.isArray(partial)) {
    const range = partial.join(".");
    const text = `BODY.PEEK[${part}]<${range}>`;
    const isPermitted =
      range === SNIPPET_RANGE || text === LONG_SNIPPET_ITEM || text === FULL_TEXT_ITEM;
    return isPermitted ? text : undefined;
  }
  return undefined;
}

/** Returns the arguments of a permitted fetch as text, or undefined for a forbidden fetch. */
function fetchText(attributes: unknown): string | undefined {
  if (!Array.isArray(attributes) || attributes.length !== 2) return undefined;
  const [range, query] = attributes as unknown[];
  if (!isAtom(range) || !/^[0-9:*,]+$/.test(range.value)) return undefined;
  const items = (Array.isArray(query) ? query : [query]).map(fetchItemText);
  if (items.length === 0 || items.includes(undefined)) return undefined;
  if (items.includes(FULL_TEXT_ITEM) && !/^\d+$/.test(range.value)) return undefined;
  return `${range.value} (${items.join(" ")})`;
}

/** Checks the commands of one connection. */
export class CommandPolicy {
  private examined = false;

  /**
   * Returns the trace text of a permitted command. Throws ForbiddenCommandError for each other
   * command. The trace has arguments only for UID FETCH, and there it has UIDs and item names.
   */
  check(name: string, attributes?: unknown): string {
    const command = name.toUpperCase();
    if (hasLineBreak(command) || hasLineBreak(attributes)) {
      throw new ForbiddenCommandError("a command with a line break");
    }
    if (command === "UID FETCH") {
      const text = fetchText(attributes);
      if (text === undefined) throw new ForbiddenCommandError("UID FETCH with a forbidden item");
      return `UID FETCH ${text}`;
    }
    if (command === "CLOSE" && this.examined) {
      this.examined = false;
      return command;
    }
    if (!ANY_ARGUMENTS.has(command)) throw new ForbiddenCommandError(command);
    if (command === "EXAMINE") this.examined = true;
    return command;
  }
}

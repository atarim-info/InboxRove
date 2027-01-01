// This check does not use the command guard of the IMAP connector. If the guard has a defect,
// this second list still finds the forbidden command.

const ANY_ARGUMENTS = new Set([
  "CAPABILITY",
  "ID",
  "LOGIN",
  "AUTHENTICATE",
  "ENABLE",
  "NAMESPACE",
  "EXAMINE",
  "STATUS",
  "NOOP",
  "LOGOUT",
]);

const FETCH_ITEM = [
  String.raw`BODY\.PEEK\[HEADER\.FIELDS \([A-Z0-9-]+(?: [A-Z0-9-]+)*\)\]`,
  String.raw`BODY\.PEEK\[(?:TEXT|1)\]<0\.2048>`,
  String.raw`BODY\.PEEK\[TEXT\]<0\.32768>`,
  "FLAGS",
  "INTERNALDATE",
  String.raw`RFC822\.SIZE`,
  "UID",
  "ENVELOPE",
  "X-GM-MSGID",
].join("|");

const UID_FETCH = new RegExp(
  String.raw`^UID FETCH [0-9:*,]+ (?:(?:${FETCH_ITEM})|\((?:${FETCH_ITEM})(?: (?:${FETCH_ITEM}))*\))$`,
  "i",
);

/** The full text is permitted only for one message in each command. */
function isPermittedFetch(line: string): boolean {
  const fullText = /BODY\.PEEK\[TEXT\]<0\.524288>/i;
  if (!fullText.test(line)) return UID_FETCH.test(line);
  return /^UID FETCH \d+ /i.test(line) && UID_FETCH.test(line.replace(fullText, "UID"));
}

/**
 * Returns each command in the trace that the read-only list in AGENTS.md does not permit.
 * A trace has one command in each item, without its tag and with the secrets removed.
 */
export function findForbiddenImapCommands(trace: readonly string[]): string[] {
  let examined = false;
  return trace.filter((line) => {
    if (/[\r\n]/.test(line)) return true;
    const [first = "", second = ""] = line.toUpperCase().split(" ");
    if (first === "EXAMINE") examined = true;
    if (first === "CLOSE") {
      const permitted = examined && line.length === "CLOSE".length;
      examined = false;
      return !permitted;
    }
    if (first === "UID") return second !== "SEARCH" && !isPermittedFetch(line);
    return !ANY_ARGUMENTS.has(first);
  });
}

/**
 * The permitted commands of AGENTS.md, written a second time. The command guard has its own
 * list, and this check must also find a defect in the guard.
 */
const PERMITTED = [
  /^(CAPABILITY|ID|LOGIN|AUTHENTICATE|ENABLE|NAMESPACE|EXAMINE|STATUS|UID SEARCH|NOOP|LOGOUT)$/,
  /^UID FETCH [\d:*,]+ \((?:(?:FLAGS|INTERNALDATE|RFC822\.SIZE|UID|ENVELOPE|X-GM-MSGID|BODY\.PEEK\[HEADER\.FIELDS \([A-Z0-9 -]+\)\]|BODY\.PEEK\[(?:TEXT|1)\]<0\.2048>|BODY\.PEEK\[TEXT\]<0\.32768>)(?: (?!\))|(?=\))))+\)$/,
];

/** Returns the commands that InboxRove must never send. `CLOSE` needs an `EXAMINE` before it. */
export function findForbiddenCommands(trace: readonly string[]): string[] {
  return trace.filter((line, index) =>
    line === "CLOSE"
      ? !trace.slice(0, index).includes("EXAMINE")
      : !PERMITTED.some((pattern) => pattern.test(line)),
  );
}

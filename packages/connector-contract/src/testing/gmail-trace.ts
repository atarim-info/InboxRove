// This check does not use the guard of the Gmail connector. If the guard has a defect, this
// second list still finds the forbidden request.

const TOKEN_REQUEST = "POST https://oauth2.googleapis.com/token";
const READ_REQUEST =
  /^GET https:\/\/gmail\.googleapis\.com\/gmail\/v1\/users\/me\/(profile|history|messages|messages\/[\w-]+|labels|labels\/[\w-]+)(?:\?(\S*))?$/;

/**
 * Returns each request in the trace that the read-only list in AGENTS.md does not permit. An
 * item of a trace has the method and the address, for example `GET https://...`.
 */
export function findForbiddenGmailRequests(trace: readonly string[]): string[] {
  return trace.filter((line) => {
    if (line === TOKEN_REQUEST) return false;
    const [, method = "", query = ""] = READ_REQUEST.exec(line) ?? [];
    if (method === "") return true;
    if (!method.startsWith("messages/")) return false;
    const format = new URLSearchParams(query).getAll("format").join();
    return format !== "metadata" && format !== "full";
  });
}

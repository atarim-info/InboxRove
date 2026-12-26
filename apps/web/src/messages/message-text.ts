/** Returns the name from `Name <address>`, or the address when there is no name. */
export function senderName(from: string): string {
  const [, name = "", address = ""] = /^(.*)<([^<>]*)>\s*$/.exec(from) ?? [];
  const cleanName = name.trim().replace(/^"(.*)"$/, "$1");
  return cleanName || address || from || "(no sender)";
}

export const subjectText = (subject: string): string => subject.trim() || "(no subject)";

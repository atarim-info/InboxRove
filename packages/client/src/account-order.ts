import type { Account } from "@inboxrove/api-types";

export type MailboxOrder = "name" | "domain";

/** For a label without an address, such as "Work". */
function domainOf({ connectorKind, username }: Account): string {
  return connectorKind === "gmail" ? "gmail.com" : (username?.split("@")[1] ?? "");
}

export function sortAccounts(accounts: readonly Account[], order: MailboxOrder): Account[] {
  const keyOf = (account: Account): string => {
    const [name = "", domain = ""] = account.label.split("@");
    return order === "domain" ? `${domain || domainOf(account)}@${name}` : `${name}@${domain}`;
  };
  return [...accounts].sort((a, b) => keyOf(a).localeCompare(keyOf(b)));
}

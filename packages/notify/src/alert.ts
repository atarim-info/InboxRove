/**
 * An alert has only a type and numbers. So no sender, subject, address or account name can get
 * into the text, also not by mistake.
 */
export interface Alert {
  readonly type: "new_mail" | "accounts_stopped" | "accounts_recovered";
  readonly accountCount: number;
  /** Only for `new_mail`. */
  readonly messageCount?: number;
}

export interface Notifier {
  /** Rejects if the alert service did not accept the alert. It has a time limit. */
  send(alert: Alert): Promise<void>;
}

const count = (value: number, name: string): string => {
  // A type is not a check at run time. Only a number may reach the text.
  if (!Number.isSafeInteger(value) || value < 1) throw new RangeError("The count is not valid");
  return `${value} ${name}${value === 1 ? "" : "s"}`;
};

export function alertText({ type, accountCount, messageCount = 0 }: Alert): string {
  const accounts = count(accountCount, "account");
  switch (type) {
    case "new_mail":
      return `${count(messageCount, "new message")} in ${accounts}`;
    case "accounts_stopped":
      return `InboxRove cannot check ${accounts}. Open InboxRove to see why.`;
    case "accounts_recovered":
      return `InboxRove checks ${accounts} again.`;
  }
}

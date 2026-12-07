export interface SeedAccount {
  readonly email: string;
  readonly imapUser: string;
  readonly password: string;
  readonly label: string;
}

export interface SeedMessageSpec {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly cc?: string;
  readonly subject: string;
  readonly dateHeader?: string;
  readonly bodyText: string;
}

export const DEV_SEED_ACCOUNTS: readonly SeedAccount[] = [
  {
    email: "alice@example.test",
    imapUser: "alice",
    password: "dev-pass-alice",
    label: "Alice Dev",
  },
  {
    email: "bob@example.test",
    imapUser: "bob",
    password: "dev-pass-bob",
    label: "Bob Dev",
  },
];

const BASE_TIMESTAMP_MS = Date.UTC(2026, 10, 1, 8, 0, 0);

function formatRfc2822(ms: number): string {
  return new Date(ms).toUTCString().replace("GMT", "+0000");
}

function encodeBase64Word(text: string): string {
  return `=?UTF-8?B?${Buffer.from(text, "utf8").toString("base64")}?=`;
}

export function buildSeedMessagesForAccount(account: SeedAccount, count = 50): SeedMessageSpec[] {
  const messages: SeedMessageSpec[] = [];

  for (let i = 1; i <= count; i += 1) {
    const seq = String(i).padStart(2, "0");
    const msgDate = formatRfc2822(BASE_TIMESTAMP_MS + i * 3600_000);
    const baseId = `<seed-${account.email.split("@")[0]}-${seq}@example.test>`;

    if (i === 1) {
      messages.push({
        id: baseId,
        from: `${encodeBase64Word("José García")} <jose@sender.test>`,
        to: account.email,
        subject: encodeBase64Word("Quarterly report — UTF-8 encoded subject"),
        dateHeader: msgDate,
        bodyText: "UTF-8 encoded header test message.",
      });
    } else if (i === 2) {
      messages.push({
        id: baseId,
        from: "=?ISO-8859-1?Q?M=FCller_Team?= <muller@sender.test>",
        to: account.email,
        subject: "=?ISO-8859-1?Q?Re:_Caf=E9_invoice_#42?=",
        dateHeader: msgDate,
        bodyText: "ISO-8859-1 Q-encoded header test message.",
      });
    } else if (i === 3) {
      messages.push({
        id: baseId,
        from: "Missing Date Sender <nodate@sender.test>",
        to: account.email,
        subject: "Message without a Date header",
        bodyText: "Fallback to INTERNALDATE when Date header is absent.",
      });
    } else if (i === 4) {
      messages.push({
        id: baseId,
        from: "Bad Date Sender <baddate@sender.test>",
        to: account.email,
        subject: "Message with malformed Date header",
        dateHeader: "Not-A-Valid-Date 99 XYZ 2099",
        bodyText: "Fallback to INTERNALDATE when Date header is malformed.",
      });
    } else if (i === 5) {
      messages.push({
        id: baseId,
        from: "Security Test <xss@sender.test>",
        to: account.email,
        cc: "audit@example.test, ops@example.test",
        subject: "<script>alert('xss')</script> & <b>bold</b> subject",
        dateHeader: msgDate,
        bodyText: "Plain-text rendering test for HTML/script characters.",
      });
    } else if (i === 6) {
      messages.push({
        id: baseId,
        from: "Long Subject Bot <long@sender.test>",
        to: `${account.email}, team-a@example.test, team-b@example.test`,
        subject: `Long subject ${seq}: ${"A".repeat(240)}`,
        dateHeader: msgDate,
        bodyText: "Long subject and multiple recipients test.",
      });
    } else {
      messages.push({
        id: baseId,
        from: `Sender ${seq} <sender${seq}@sender.test>`,
        to: account.email,
        subject: `Dev seed message #${seq} for ${account.label}`,
        dateHeader: msgDate,
        bodyText: `Plain body text for dev seed message #${seq}.`,
      });
    }
  }

  return messages;
}

export function formatRfc822Message(spec: SeedMessageSpec): string {
  const lines = [
    `From: ${spec.from}`,
    `To: ${spec.to}`,
    ...(spec.cc ? [`Cc: ${spec.cc}`] : []),
    `Subject: ${spec.subject}`,
    ...(spec.dateHeader ? [`Date: ${spec.dateHeader}`] : []),
    `Message-ID: ${spec.id}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "",
    spec.bodyText,
  ];
  return lines.join("\r\n");
}

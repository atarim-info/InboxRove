import process from "node:process";
import { seedDevMailboxes } from "../packages/test-kit/dist/index.js";

const result = await seedDevMailboxes({
  smtpHost: process.env.GREENMAIL_HOST ?? "127.0.0.1",
  smtpPort: Number(process.env.GREENMAIL_SMTP_PORT ?? "3025"),
  imapHost: process.env.GREENMAIL_HOST ?? "127.0.0.1",
  imapPort: Number(process.env.GREENMAIL_IMAP_PORT ?? "3143"),
});

for (const acct of result.accounts) {
  process.stdout.write(`Seeded ${acct.email}: existing=${acct.existing}, sent=${acct.sent}\n`);
}

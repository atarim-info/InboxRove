import net from "node:net";
import { runReadOnlyImapSmoke } from "./imap-smoke-client.js";
import {
  DEV_SEED_ACCOUNTS,
  buildSeedMessagesForAccount,
  formatRfc822Message,
} from "./seed-fixtures.js";

export interface DevSeedOptions {
  readonly smtpHost?: string;
  readonly smtpPort?: number;
  readonly imapHost?: string;
  readonly imapPort?: number;
  readonly targetCountPerAccount?: number;
}

export interface DevSeedResult {
  readonly accounts: ReadonlyArray<{
    readonly email: string;
    readonly existing: number;
    readonly sent: number;
  }>;
}

function sendSmtpMessage(
  host: string,
  port: number,
  from: string,
  to: string,
  rawMessage: string,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    socket.setTimeout(10_000);
    let buffer = "";
    let step = 0;

    const escaped = rawMessage.replace(/(^|\r\n)\./g, "$1..");
    const commands = [
      "EHLO localhost\r\n",
      `MAIL FROM:<${from}>\r\n`,
      `RCPT TO:<${to}>\r\n`,
      "DATA\r\n",
      `${escaped}\r\n.\r\n`,
      "QUIT\r\n",
    ];

    socket.on("data", (chunk) => {
      buffer += chunk.toString("utf8");
      const lines = buffer.split("\r\n");
      if (lines.length < 2) {
        return;
      }
      const lastComplete = lines[lines.length - 2] ?? "";
      if (!/^\d{3} /.test(lastComplete)) {
        return;
      }
      buffer = "";

      const code = Number(lastComplete.slice(0, 3));
      if (code >= 400) {
        socket.destroy();
        reject(new Error(`SMTP error at step ${step}: ${lastComplete}`));
        return;
      }

      const nextCmd = commands[step];
      step += 1;
      if (nextCmd) {
        socket.write(nextCmd, "utf8");
      } else {
        socket.end();
        resolve();
      }
    });

    socket.on("error", reject);
    socket.on("timeout", () => {
      socket.destroy();
      reject(new Error("SMTP timeout"));
    });
  });
}

export async function seedDevMailboxes(options: DevSeedOptions = {}): Promise<DevSeedResult> {
  const smtpHost = options.smtpHost ?? "127.0.0.1";
  const smtpPort = options.smtpPort ?? 3025;
  const imapHost = options.imapHost ?? "127.0.0.1";
  const imapPort = options.imapPort ?? 3143;
  const targetCount = options.targetCountPerAccount ?? 50;

  const accounts: Array<{ email: string; existing: number; sent: number }> = [];

  for (const account of DEV_SEED_ACCOUNTS) {
    const summary = await runReadOnlyImapSmoke({
      host: imapHost,
      port: imapPort,
      user: account.imapUser,
      password: account.password,
    });

    const missing = Math.max(0, targetCount - summary.exists);
    if (missing === 0) {
      accounts.push({ email: account.email, existing: summary.exists, sent: 0 });
      continue;
    }

    const specs = buildSeedMessagesForAccount(account, targetCount).slice(summary.exists);
    for (const spec of specs) {
      const raw = formatRfc822Message(spec);
      await sendSmtpMessage(smtpHost, smtpPort, "seed@sender.test", account.email, raw);
    }
    accounts.push({ email: account.email, existing: summary.exists, sent: specs.length });
  }

  return { accounts };
}

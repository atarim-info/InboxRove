import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import process from "node:process";
import { createInterface } from "node:readline/promises";
import { checkMailbox } from "../apps/live-check/dist/index.js";
import { DestinationPolicy, PROVIDER_PRESETS } from "../packages/connector-imap/dist/index.js";
import { askHidden } from "./ask-hidden.mjs";
import { readMongoUri } from "./mongo-tools.mjs";

const REPORT_DIRECTORY = resolve("live-check-reports");

async function askUser() {
  const prompt = createInterface({ input: process.stdin, output: process.stderr });
  try {
    return (await prompt.question("Mail address or user name of the test account: ")).trim();
  } finally {
    prompt.close();
  }
}

async function main() {
  const provider = PROVIDER_PRESETS.find(({ id }) => id === process.argv[2]);
  if (!provider) {
    const ids = PROVIDER_PRESETS.map(({ id }) => id).join(", ");
    throw new Error(`Give one provider: ${ids}. For example: pnpm verify:live gmail`);
  }
  if (!process.stdin.isTTY) throw new Error("Run this command in a terminal. It asks questions.");

  const { host, port, id } = provider;
  const report = await checkMailbox({
    mongoUri: readMongoUri(),
    imap: {
      host,
      port,
      user: await askUser(),
      password: await askHidden("App password (InboxRove does not save it): "),
      destinations: new DestinationPolicy({ allowedHosts: [host] }),
    },
    onStep: (text) => process.stdout.write(`Done: ${text}\n`),
  });

  mkdirSync(REPORT_DIRECTORY, { recursive: true });
  const file = join(REPORT_DIRECTORY, `${id}-${report.startedAt.replaceAll(":", "-")}.json`);
  writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600 });
  for (const problem of report.problems) process.stdout.write(`Problem: ${problem}\n`);
  process.stdout.write(
    report.passed
      ? "PASSED: InboxRove did not change the mailbox.\n"
      : "FAILED. If new mail came or you used the mailbox during the check, run it again.\n",
  );
  process.stdout.write(`Report: ${file}\n`);
  if (!report.passed) process.exitCode = 1;
}

try {
  await main();
} catch (err) {
  // The library can put the answer of the mail server on the error. Show only the message.
  process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
  process.exitCode = 1;
}

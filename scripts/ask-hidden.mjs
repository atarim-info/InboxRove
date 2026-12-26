import process from "node:process";
import { createInterface } from "node:readline/promises";
import { Writable } from "node:stream";

// Shows the question but not the characters that the owner types.
export async function askHidden(question) {
  process.stderr.write(question);
  const output = new Writable({ write: (_chunk, _encoding, done) => done() });
  const prompt = createInterface({ input: process.stdin, output, terminal: true });
  prompt.once("SIGINT", () => process.exit(130));
  try {
    return await prompt.question("");
  } finally {
    prompt.close();
    process.stderr.write("\n");
  }
}

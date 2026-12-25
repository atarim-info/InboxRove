import { execSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import process from "node:process";

const allowlistPath = resolve(process.cwd(), ".github/license-allowlist.json");
const allowlist = JSON.parse(readFileSync(allowlistPath, "utf8"));
const approved = new Set(allowlist.approved);
// Some packages offer two licenses, and the user takes one. This records which one InboxRove takes.
const choices = allowlist.choices ?? {};
const exceptions = allowlist.transitiveDevExceptions ?? {};

function matchesPattern(name, pattern) {
  if (pattern.endsWith("*")) {
    return name.startsWith(pattern.slice(0, -1));
  }
  return name === pattern;
}

const raw = execSync("pnpm licenses list --json", { encoding: "utf8" });
const byLicense = JSON.parse(raw);

const violations = [];
for (const [license, packages] of Object.entries(byLicense)) {
  if (approved.has(choices[license] ?? license)) {
    continue;
  }
  const allowedPatterns = exceptions[license] ?? [];
  for (const pkg of packages) {
    const isExcepted = allowedPatterns.some((pattern) => matchesPattern(pkg.name, pattern));
    if (!isExcepted) {
      violations.push(`${pkg.name} (${license})`);
    }
  }
}

if (violations.length > 0) {
  process.stderr.write(`Unapproved dependency licenses found:\n- ${violations.join("\n- ")}\n`);
  process.exit(1);
}

process.stdout.write("All dependency licenses match .github/license-allowlist.json.\n");

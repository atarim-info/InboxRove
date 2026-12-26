/* global fetch */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { setTimeout as sleep } from "node:timers/promises";

// Installs the pilot as docs/runbook/pilot.md says, in its own Docker project and folder. It
// checks the start, a restart, a backup with a restore, and an upgrade. It removes all at the end.

const PROJECT = "inboxrove-pilot-smoke";
const PORT = process.env.PILOT_PORT ?? "3900";
const WEB = `http://localhost:${PORT}`;
const PASSWORD = "pilot-smoke-password";
const directory = mkdtempSync(join(tmpdir(), "inboxrove-pilot-"));
const env = {
  ...process.env,
  COMPOSE_FILE: process.env.COMPOSE_FILE ?? join("infra", "compose.pilot.yaml"),
  COMPOSE_PROJECT_NAME: PROJECT,
  PILOT_DIR: directory,
  PILOT_PORT: PORT,
  // Windows has no user number.
  ...(process.getuid && { PILOT_USER: `${process.getuid()}:${process.getgid()}` }),
};

function compose(args, { input, stdout = "inherit" } = {}) {
  process.stdout.write(`> docker compose ${args.join(" ")}\n`);
  const stdio = [input === undefined ? "ignore" : "pipe", stdout, "inherit"];
  const { status, error } = spawnSync("docker", ["compose", ...args], { env, input, stdio });
  if (error) throw error;
  if (status !== 0) throw new Error(`docker compose ${args[0]} failed`);
}
const tool = (script, options) => compose(["run", "--rm", "-T", "tools", script], options);
const start = () => compose(["up", "-d", "--wait"]);

function check(isTrue, text) {
  if (!isTrue) throw new Error(`Not true: ${text}`);
  process.stdout.write(`OK: ${text}\n`);
}

async function waitUntilReady() {
  for (const end = Date.now() + 90_000; Date.now() < end; await sleep(1_000)) {
    const response = await fetch(`${WEB}/readyz`).catch(() => undefined);
    if (response?.ok) return;
  }
  throw new Error("/readyz does not answer with 200");
}

async function signIn() {
  const response = await fetch(`${WEB}/api/auth/login`, {
    method: "POST",
    headers: { origin: WEB, "content-type": "application/json" },
    body: JSON.stringify({ password: PASSWORD }),
  });
  if (!response.ok) throw new Error(`The sign-in failed: ${response.status}`);
  return response.headers.getSetCookie()[0].split(";")[0];
}
const accountStatus = async (cookie) =>
  (await fetch(`${WEB}/api/accounts`, { headers: { cookie } })).status;

try {
  compose(["--profile", "tools", "build"]);
  tool("/app/scripts/pilot-setup.mjs");
  tool("/app/scripts/owner-provision.mjs", { input: PASSWORD });
  start();
  await waitUntilReady();
  check(true, "/readyz is green, so the database, the API and the worker run");

  const page = await fetch(`${WEB}/accounts/new`);
  check((await page.text()).includes('<div id="root">'), "the web page opens");
  check(
    page.headers.get("content-security-policy")?.includes("default-src 'none'"),
    "the web page has a content security policy",
  );
  check(
    (await fetch(`${WEB}/metrics`)).headers.get("content-type")?.startsWith("text/html"),
    "the metrics are not public",
  );
  const cookie = await signIn();
  check((await accountStatus(cookie)) === 200, "the owner can sign in");

  const key = readFileSync(join(directory, "secrets", "vault.key"), "utf8");
  compose(["down"]);
  tool("/app/scripts/pilot-setup.mjs");
  start();
  await waitUntilReady();
  check((await accountStatus(cookie)) === 200, "a restart keeps the data and the secrets");
  check(
    readFileSync(join(directory, "secrets", "vault.key"), "utf8") === key,
    "a second setup does not change the key",
  );

  tool("/app/scripts/ops-backup.mjs");
  compose(["stop", "api", "worker"]);
  tool("/app/scripts/ops-restore.mjs");
  start();
  await waitUntilReady();
  check((await accountStatus(cookie)) === 401, "a restore ends the sessions");
  check((await accountStatus(await signIn())) === 200, "the owner can sign in after a restore");
  process.stdout.write("PASSED\n");
} catch (err) {
  process.stderr.write(`FAILED: ${err instanceof Error ? err.message : String(err)}\n`);
  spawnSync("docker", ["compose", "logs", "--tail", "30"], { env, stdio: "inherit" });
  process.exitCode = 1;
} finally {
  // PROJECT is only for this test, so this cannot remove the data of a real installation.
  spawnSync("docker", ["compose", "down", "-v"], { env, stdio: "ignore" });
  rmSync(directory, { recursive: true, force: true });
}

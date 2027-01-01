import { spawnSync } from "node:child_process";
import process from "node:process";

// Expo sends usage data and asks its server for versions by default. InboxRove needs neither.
const { status } = spawnSync("expo", process.argv.slice(2), {
  stdio: "inherit",
  shell: process.platform === "win32",
  env: { ...process.env, CI: "1", EXPO_NO_TELEMETRY: "1", EXPO_OFFLINE: "1" },
});
process.exit(status ?? 1);

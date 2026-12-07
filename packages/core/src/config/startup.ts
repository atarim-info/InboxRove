import { readFileSync } from "node:fs";
import process from "node:process";
import { StartupConfigError } from "./errors.js";
import { loadConfig, type AppConfig } from "./schema.js";

export interface StartupDependencies {
  readonly readSchemaVersion: () => Promise<number | null>;
}

export interface VerifiedStartup {
  readonly config: AppConfig;
  readonly schemaVersion: number;
}

export function verifyVaultKeyFile(keyFilePath: string): void {
  let content: string;
  try {
    content = readFileSync(keyFilePath, "utf8").trim();
  } catch {
    throw new StartupConfigError("KEY_FILE_ERROR", `Vault key file is unreadable: ${keyFilePath}`);
  }

  if (content.length < 32) {
    throw new StartupConfigError(
      "KEY_FILE_ERROR",
      `Vault key file is empty or too short: ${keyFilePath}`,
    );
  }
}

export async function verifyStartup(
  deps: StartupDependencies,
  rawEnv: Readonly<Record<string, string | undefined>> = process.env,
): Promise<VerifiedStartup> {
  const config = loadConfig(rawEnv);
  verifyVaultKeyFile(config.VAULT_KEY_FILE);

  const currentVersion = await deps.readSchemaVersion();
  if (currentVersion === null || currentVersion !== config.EXPECTED_SCHEMA_VERSION) {
    throw new StartupConfigError(
      "SCHEMA_VERSION_MISMATCH",
      `Database schema version mismatch: expected ${config.EXPECTED_SCHEMA_VERSION}, got ${String(currentVersion)}`,
    );
  }

  return { config, schemaVersion: currentVersion };
}

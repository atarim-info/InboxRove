import process from "node:process";
import { z } from "zod";
import { StartupConfigError } from "./errors.js";
import { listMatching, NETWORK_PATTERN } from "./schema.js";

/** The settings of apps/mobile-bff. It has no secret, no key file and no database. */
const BffConfigSchema = z.object({
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
  BFF_HOST: z.string().trim().min(1).default("127.0.0.1"),
  BFF_PORT: z.coerce.number().int().min(1).max(65535).default(3001),
  /** The address of the API in the private network, for example `http://api:3000`. */
  BFF_API_URL: z
    .url({ protocol: /^https?$/ })
    .refine((value) => URL.canParse(value) && new URL(value).origin === value),
  /** Only these proxies can tell the address of the phone. */
  BFF_TRUSTED_PROXIES: listMatching(NETWORK_PATTERN),
});

export type BffConfig = z.infer<typeof BffConfigSchema>;

export function loadBffConfig(env: NodeJS.ProcessEnv = process.env): BffConfig {
  const result = BffConfigSchema.safeParse(env);
  if (result.success) return result.data;
  const names = [...new Set(result.error.issues.map(({ path }) => String(path[0])))];
  throw new StartupConfigError("CONFIG_VALIDATION_ERROR", `Missing or wrong: ${names.join(", ")}`);
}

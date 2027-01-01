import process from "node:process";
import { createLogger, loadBffConfig } from "@inboxrove/core";
import { buildBff } from "./bff.js";

const config = loadBffConfig();
const logger = createLogger({ role: "mobile-bff", level: config.LOG_LEVEL });
const app = await buildBff({
  apiUrl: config.BFF_API_URL,
  trustedProxies: config.BFF_TRUSTED_PROXIES,
  logger,
});
await app.listen({ host: config.BFF_HOST, port: config.BFF_PORT });
logger.info({ host: config.BFF_HOST, port: config.BFF_PORT }, "BFF started");

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => void app.close());
}

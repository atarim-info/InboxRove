import { createLogger, type AppLogger, type LogLevel } from "@inboxrove/core";

export function createApiLogger(level: LogLevel = "info"): AppLogger {
  return createLogger({ role: "api", level });
}

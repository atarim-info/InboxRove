import { createLogger, type AppLogger, type LogLevel } from "@inboxrove/core";

export const WORKSPACE_PACKAGE = "@inboxrove/worker";

export function createWorkerLogger(level: LogLevel = "info"): AppLogger {
  return createLogger({ role: "worker", level });
}

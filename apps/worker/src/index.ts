import { createLogger, type AppLogger, type LogLevel } from "@inboxrove/core";

export { startWorker, type RunningWorker, type WorkerOptions } from "./worker.js";
export const WORKSPACE_PACKAGE = "@inboxrove/worker";

export function createWorkerLogger(level: LogLevel = "info"): AppLogger {
  return createLogger({ role: "worker", level });
}

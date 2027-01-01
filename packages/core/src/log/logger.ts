import { randomUUID } from "node:crypto";
import pino, { type DestinationStream, type Logger as PinoLogger } from "pino";
import { redactLogValue, redactString } from "./redact.js";

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface AppLogger {
  debug(fields: Record<string, unknown>, message: string): void;
  info(fields: Record<string, unknown>, message: string): void;
  warn(fields: Record<string, unknown>, message: string): void;
  error(fields: Record<string, unknown>, message: string): void;
  child(bindings: Record<string, unknown>): AppLogger;
}

export interface CreateLoggerOptions {
  readonly level?: LogLevel;
  readonly role?: "api" | "worker" | "cli" | "mobile-bff";
  readonly destination?: DestinationStream;
}

const PINO_REDACT_PATHS = [
  "password",
  "appPassword",
  "secret",
  "token",
  "accessToken",
  "refreshToken",
  "authorization",
  "cookie",
  "cursor",
  "continuation",
  "subject",
  "address",
  "email",
  "from",
  "to",
  "cc",
  "bcc",
  "recipient",
  "sender",
  "rawHeaders",
  "headers",
  "snippet",
  "text",
  "*.password",
  "*.token",
  "*.cursor",
  "*.subject",
  "*.address",
  "*.email",
  "*.rawHeaders",
];

function wrapPino(instance: PinoLogger): AppLogger {
  const safeLog = (level: LogLevel, fields: Record<string, unknown>, message: string): void => {
    const sanitized = redactLogValue(fields) as Record<string, unknown>;
    instance[level](sanitized, redactString(message));
  };

  return {
    debug: (fields, message) => safeLog("debug", fields, message),
    info: (fields, message) => safeLog("info", fields, message),
    warn: (fields, message) => safeLog("warn", fields, message),
    error: (fields, message) => safeLog("error", fields, message),
    child: (bindings) =>
      wrapPino(instance.child(redactLogValue(bindings) as Record<string, unknown>)),
  };
}

export function createLogger(options: CreateLoggerOptions = {}): AppLogger {
  const baseBindings = options.role ? { role: options.role } : {};
  const pinoOptions = {
    level: options.level ?? "info",
    base: baseBindings,
    redact: {
      paths: PINO_REDACT_PATHS,
      censor: "[REDACTED]",
    },
  };

  const instance = options.destination ? pino(pinoOptions, options.destination) : pino(pinoOptions);

  return wrapPino(instance);
}

export function createRequestId(): string {
  return randomUUID();
}

export function withRequestId(logger: AppLogger, requestId: string): AppLogger {
  return logger.child({ requestId });
}

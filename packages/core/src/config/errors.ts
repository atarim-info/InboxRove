export type StartupErrorCode =
  "CONFIG_VALIDATION_ERROR" | "SECRET_FILE_ERROR" | "KEY_FILE_ERROR" | "SCHEMA_VERSION_MISMATCH";

export class StartupConfigError extends Error {
  readonly code: StartupErrorCode;

  constructor(code: StartupErrorCode, message: string) {
    super(message);
    this.name = "StartupConfigError";
    this.code = code;
  }
}

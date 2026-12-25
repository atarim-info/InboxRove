import {
  MongoError,
  MongoNetworkError,
  MongoNetworkTimeoutError,
  MongoNotConnectedError,
  MongoServerError,
  MongoServerSelectionError,
} from "mongodb";
import { describe, expect, it } from "vitest";
import { isDatabaseUnavailable } from "../src/index.js";

describe("isDatabaseUnavailable", () => {
  it("accepts connection errors and errors that the server marks as temporary", () => {
    const primaryChanged = new MongoServerError({ message: "not primary", code: 10107 });
    primaryChanged.addErrorLabel("RetryableWriteError");
    for (const err of [
      new MongoNetworkError("x"),
      new MongoNetworkTimeoutError("x"),
      new MongoNotConnectedError("x"),
      new MongoServerSelectionError("x", {} as never),
      primaryChanged,
    ]) {
      expect(isDatabaseUnavailable(err), err.name).toBe(true);
    }
  });

  it("rejects all other errors", () => {
    const duplicate = new MongoServerError({ message: "duplicate key", code: 11000 });
    for (const err of [duplicate, new MongoError("x"), new Error("x"), "x", null, undefined]) {
      expect(isDatabaseUnavailable(err)).toBe(false);
    }
  });
});

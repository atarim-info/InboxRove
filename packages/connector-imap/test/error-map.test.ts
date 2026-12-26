import { ConnectorError } from "@inboxrove/connector-contract";
import { describe, expect, it } from "vitest";
import { toConnectorError } from "../src/error-map.js";

describe("toConnectorError", () => {
  it("keeps the wait time of a throttled server", () => {
    const error = Object.assign(new Error("private text"), {
      code: "ETHROTTLE",
      throttleReset: 90_000,
    });
    const result = toConnectorError(error);
    expect(result).toMatchObject({ code: "rate_limited", retryAfterMs: 90_000 });
    expect(result.message).not.toContain("private");
  });

  it.each([undefined, null, new Error("x"), { throttleReset: "soon" }, { throttleReset: -1 }])(
    "has no wait time for %j",
    (error) => {
      expect(toConnectorError(error).retryAfterMs).toBeUndefined();
    },
  );

  it("does not change a connector error", () => {
    const error = new ConnectorError("cursor_invalid");
    expect(toConnectorError(error)).toBe(error);
  });
});

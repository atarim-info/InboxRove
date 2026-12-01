import { describe, expect, it } from "vitest";
import { WORKSPACE_PACKAGE } from "../src/index.js";

describe("@inboxrove/connector-gmail", () => {
  it("exports its workspace package identifier", () => {
    expect(WORKSPACE_PACKAGE).toBe("@inboxrove/connector-gmail");
  });
});

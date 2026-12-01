import { describe, expect, it } from "vitest";
import { WORKSPACE_PACKAGE } from "../src/index.js";

describe("@inboxrove/core", () => {
  it("exports its workspace package identifier", () => {
    expect(WORKSPACE_PACKAGE).toBe("@inboxrove/core");
  });
});

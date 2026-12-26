import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { generateApiTypes, typeOf } from "../../../scripts/api-types.mjs";

describe("@inboxrove/api-types", () => {
  it("has the types of the current docs/api/openapi.yaml", async () => {
    const file = await readFile(new URL("../src/generated.ts", import.meta.url), "utf8");
    expect(file, "Run pnpm api:types").toBe(await generateApiTypes());
  });

  it("stops at a schema that it does not know", () => {
    expect(() => typeOf({ type: "string", pattern: "a" })).toThrow("pattern");
    expect(() => typeOf({ type: "decimal" })).toThrow("decimal");
    expect(() => typeOf({ type: "object", properties: {} })).toThrow("additionalProperties");
  });
});

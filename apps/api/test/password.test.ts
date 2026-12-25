import { describe, expect, it } from "vitest";
import { hashPassword, verifyPassword } from "../src/index.js";

const PASSWORD = "correct horse battery staple";

describe("password hash", () => {
  it("accepts the right password and rejects a wrong password", async () => {
    const hash = await hashPassword(PASSWORD);
    expect(await verifyPassword(PASSWORD, hash)).toBe(true);
    expect(await verifyPassword(`${PASSWORD} `, hash)).toBe(false);
  });

  it("uses a new salt each time and never contains the password", async () => {
    const [first, second] = await Promise.all([hashPassword(PASSWORD), hashPassword(PASSWORD)]);
    expect(first).not.toBe(second);
    expect(first).not.toContain(PASSWORD);
  });

  it("treats composed and decomposed Unicode as the same password", async () => {
    const hash = await hashPassword("caf\u00e9 caf\u00e9 caf\u00e9");
    expect(await verifyPassword("cafe\u0301 cafe\u0301 cafe\u0301", hash)).toBe(true);
  });

  it("rejects a password shorter than 12 characters", async () => {
    await expect(hashPassword("elevenchars")).rejects.toThrow(/at least 12/);
  });

  it("throws for a damaged stored hash", async () => {
    await expect(verifyPassword(PASSWORD, "not-a-hash")).rejects.toThrow(/Unsupported/);
  });
});

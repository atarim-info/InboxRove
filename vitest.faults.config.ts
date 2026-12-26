import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["apps/*/test/faults/**/*.test.ts"],
    testTimeout: 60_000,
  },
});

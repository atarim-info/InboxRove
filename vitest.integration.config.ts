import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["apps/*/test/integration/**/*.test.ts", "packages/*/test/integration/**/*.test.ts"],
    testTimeout: 20_000,
    // Some tests run pnpm commands that build packages/*/dist again. Another test file
    // that starts a command at that moment would read a half-written build.
    fileParallelism: false,
  },
});

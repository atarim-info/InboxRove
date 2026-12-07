import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  {
    ignores: ["**/dist/**", "**/node_modules/**", "**/coverage/**", "spike/**"],
  },
  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    rules: {
      "no-console": "error",
      "no-restricted-properties": [
        "error",
        {
          object: "process",
          property: "env",
          message: "Read settings only through @inboxrove/core config.",
        },
      ],
    },
  },
  {
    files: [
      "packages/core/src/config/**/*.ts",
      "scripts/**/*.mjs",
      "**/test/**/*.ts",
      "vitest*.config.ts",
    ],
    rules: {
      "no-restricted-properties": "off",
    },
  },
);

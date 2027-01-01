import js from "@eslint/js";
import tseslint from "typescript-eslint";

const GUARDED_IMAP_ONLY = {
  group: ["imapflow", "imapflow/*"],
  message: "Use createReadOnlyImapClient() from @inboxrove/connector-imap.",
};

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
      "apps/*/scripts/**/*.mjs",
      "**/test/**/*.ts",
      "vitest*.config.ts",
      "apps/web/vite.config.ts",
    ],
    rules: {
      "no-restricted-properties": "off",
    },
  },
  {
    // Every query must have an owner filter. ownerCollection() from @inboxrove/db adds it.
    files: ["apps/*/src/**/*.{ts,tsx}", "packages/db/src/**/*.ts"],
    ignores: [
      // This file adds the owner filter.
      "packages/db/src/owner-collection.ts",
      // The login, or the request of a phone, must find the owner first. Only after that is the
      // owner known.
      "packages/db/src/owner.ts",
      "packages/db/src/session.ts",
      "packages/db/src/device.ts",
      // The worker looks for due accounts of all owners. Each later step uses the owner of the lease.
      "packages/db/src/lease.ts",
      // The worker works for all owners, and the heartbeat has no data of an owner.
      "packages/db/src/heartbeat.ts",
      // One alert covers the accounts of all owners. It has only a number.
      "packages/db/src/stopped-alert.ts",
      // The report covers the accounts of all owners. It has only numbers and mail servers.
      "packages/db/src/freshness.ts",
      // The maintenance commands work on the whole database.
      "packages/db/src/backup.ts",
      "packages/db/src/text-claim.ts",
      "packages/db/src/credential-rotation.ts",
      "packages/db/src/migrate.ts",
    ],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...[
          "MemberExpression[property.name=/^(collection|command|aggregate)$/]",
          "MemberExpression[property.value=/^(collection|command|aggregate)$/]",
          "ObjectPattern > Property[key.name=/^(collection|command|aggregate)$/]",
        ].map((selector) => ({
          selector,
          message:
            "Use ownerCollection() from @inboxrove/db, so that the query has an owner filter.",
        })),
      ],
    },
  },
  {
    files: ["apps/*/src/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [{ name: "mongodb", message: "Use the functions of @inboxrove/db." }],
          patterns: [GUARDED_IMAP_ONLY],
        },
      ],
    },
  },
  {
    // Each IMAP command must go through the read-only guard. See ADR 0002.
    files: ["**/*.{ts,tsx}", "**/*.mjs"],
    ignores: [
      "packages/connector-imap/src/guarded-client.ts",
      "packages/connector-imap/spike/**",
      // This block has its own import rule, and a second rule would replace it.
      "apps/*/src/**/*.{ts,tsx}",
    ],
    rules: {
      "no-restricted-imports": ["error", { patterns: [GUARDED_IMAP_ONLY] }],
    },
  },
);

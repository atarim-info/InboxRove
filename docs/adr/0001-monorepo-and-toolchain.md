# ADR 0001: Monorepo layout and toolchain

- **Status:** Accepted
- **Date:** 2026-12-01
- **Task:** T1.1

## Context

InboxRove needs a single TypeScript monorepo for the API, background sync worker, web client, and shared domain/connector packages. Coding agents and human contributors need reproducible installs, strict type checking, linting, formatting, and a fast test runner.

## Decision

1. **Workspace manager:** Use `pnpm` workspaces (`apps/*` and `packages/*`), pinned via `packageManager: "pnpm@9.15.0"`.
2. **Runtime:** Pin Node.js Active LTS `22.23.1` in `.nvmrc` and `>=22.23.1 <23` in `package.json` `engines`.
3. **TypeScript:** Pin `typescript@5.9.3` (Apache-2.0) with strict mode (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`) in `tsconfig.base.json`. Why `5.9.3` instead of `7.x`: `typescript-eslint@8.74.0` requires `typescript < 6.1.0`.
4. **Linting and formatting:** Pin `eslint@10.16.0`, `@eslint/js@10.0.1`, `typescript-eslint@8.74.0`, and `prettier@3.10.1` (all MIT). Enforce `no-console: error` in ESLint.
5. **Test runner:** Pin `vitest@5.1.2` (MIT) and `@types/node@22.20.7` (MIT).

## Pinned root devDependencies

| Package             | Version   | License    |
| ------------------- | --------- | ---------- |
| `typescript`        | `5.9.3`   | Apache-2.0 |
| `vitest`            | `5.1.2`   | MIT        |
| `eslint`            | `10.16.0` | MIT        |
| `@eslint/js`        | `10.0.1`  | MIT        |
| `typescript-eslint` | `8.74.0`  | MIT        |
| `prettier`          | `3.10.1`  | MIT        |
| `@types/node`       | `22.20.7` | MIT        |

## Consequences

- Every workspace package uses ESM (`"type": "module"`) and `NodeNext` module resolution.
- All new dependencies must be pinned to exact versions and have their license recorded.

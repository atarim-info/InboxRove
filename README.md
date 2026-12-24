# InboxRove

[![CI](https://github.com/atarim-info/InboxRove/actions/workflows/ci.yml/badge.svg)](https://github.com/atarim-info/InboxRove/actions/workflows/ci.yml)

**All your inboxes. One view.**

InboxRove is a planned client/server application with web and Android clients for monitoring multiple email accounts in one place.

**Mobile platform order:** Android first; iOS scope and timing are TBD.

## First release

- Unified recent-message metadata across connected accounts.
- Account health, background synchronization, filtering and search.
- Local new-message indicators with read-only provider behavior.
- Android monitoring through the same backend; server monitoring continues when the app is closed.

Full message reading, mailbox organization and sending are later phases. Android OS push alerts are a proposed follow-up, not a requirement for the first mobile monitor.

## Project status

Planning stage. This repository currently contains an initial README; application code, live integrations and deployments have not been created. Detailed technical choices and provider support are still under review.

The canonical PRD, detailed design and decision register are maintained under `InboxRove/` in the owner's separate Documentation repository. Those private planning artifacts are not mirrored here.

## Develop

Prerequisites:

- Node.js `22.23.1` (see `.nvmrc`)
- `pnpm` `9.15.0` (see `packageManager` in `package.json`)

Verify a clean checkout with:

```bash
pnpm install --frozen-lockfile
pnpm build
pnpm lint
pnpm typecheck
pnpm test
```

## Local services

Start the single-node MongoDB replica set and GreenMail test IMAP server with Docker:

```bash
pnpm dev:up
pnpm dev:seed
pnpm test:integration
```

Stop and remove the local containers and volumes:

```bash
pnpm dev:down
```

Seeded dev test accounts (`alice@example.test` and `bob@example.test`) use fake credentials only for local testing.

## License

Copyright 2026 InboxRove contributors.

Licensed under the [Apache License, Version 2.0](LICENSE).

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

You can read the full text of a message, without pictures and attachments. Mailbox organization and sending are later phases. Android OS push alerts are a proposed follow-up, not a requirement for the first mobile monitor.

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

Start InboxRove itself. The API answers the browser. The worker reads the mail:

1. Copy `.env.example` to `.env` in `apps/api` and in `apps/worker`, and set the secrets. See [docs/configuration.md](docs/configuration.md).
2. In one terminal, run `pnpm start:api`.
3. In a second terminal, run `pnpm start:worker`.
4. Open `http://localhost:3000/readyz`. The answer `{"status":"ok"}` tells that both work.

Stop and remove the local containers and volumes:

```bash
pnpm dev:down
```

Seeded dev test accounts (`alice@example.test` and `bob@example.test`) use fake credentials only for local testing.

## API description

[docs/api/openapi.yaml](docs/api/openapi.yaml) describes the API. After you change it, make the TypeScript types in `packages/api-types` again:

```bash
pnpm api:types
```

For web development without a database, start a mock server. It answers with the examples from the description, also for planned routes:

```bash
pnpm api:mock
```

It listens on `http://127.0.0.1:3100`. Set `API_MOCK_PORT` to use another port.

## Web app

The web app is in `apps/web`. It uses React, Vite and Tailwind CSS. To develop it with the mock server:

1. Run `pnpm build`.
2. In one terminal, run `pnpm api:mock`.
3. In a second terminal, run `pnpm dev`.
4. Open `http://localhost:5173`. Any password works, except `wrong-password`.

To use the real API instead of the mock server:

1. Add `ALLOWED_ORIGINS=http://localhost:5173` to `apps/api/.env`. If the API runs already, restart it.
2. Start the API with `pnpm start:api`.
3. Set the environment variable `API_URL` to `http://127.0.0.1:3000`, then run `pnpm dev`.

### Browser tests

`pnpm test:e2e` runs the web app in Chromium with Playwright, a program that controls a browser. Each test starts the real API and the real worker with an empty database.

1. Run `pnpm build`, `pnpm dev:up` and `pnpm dev:seed`.
2. One time only: run `pnpm exec playwright install chromium`.
3. Run `pnpm test:e2e`.

## Install

To use InboxRove on your computer, follow the [pilot runbook](docs/runbook/pilot.md). You need only Docker and Git. To read Gmail without an app password, see [Sign in with Google](docs/runbook/google-sign-in.md). For a server on the internet, follow the [server runbook](docs/runbook/server.md).

`pnpm test:pilot` does the steps of this runbook in a separate Docker project. It removes the project at the end.

## License

Copyright 2026 InboxRove contributors.

Licensed under the [Apache License, Version 2.0](LICENSE).

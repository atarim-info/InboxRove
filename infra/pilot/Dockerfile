# The images of the pilot installation. See docs/runbook/pilot.md.

FROM node:22.23.1-bookworm-slim AS build
WORKDIR /app
ENV CI=true COREPACK_ENABLE_DOWNLOAD_PROMPT=0
RUN corepack enable
COPY . .
# The web page shows this commit ID. Without it, the page shows only the version number.
ARG VITE_APP_COMMIT=""
RUN pnpm install --frozen-lockfile && pnpm build && pnpm install --prod --frozen-lockfile

FROM node:22.23.1-bookworm-slim AS app
WORKDIR /app
ENV NODE_ENV=production
COPY --from=build /app /app
USER node
CMD ["apps/api/dist/server.js"]

# The maintenance commands need mongodump and mongorestore from the MongoDB image.
FROM mongo:8.0 AS tools
ENV NODE_ENV=production
COPY --from=build /usr/local/bin/node /usr/local/bin/node
COPY --from=build /app /app
# This image has volumes in /data, so the pilot folder has another place.
WORKDIR /pilot
ENTRYPOINT ["node"]

FROM caddy:2.11.9-alpine AS web
# The server uses a port above 1024, so it needs no special right.
RUN setcap -r /usr/bin/caddy
COPY infra/pilot/Caddyfile /etc/caddy/Caddyfile
COPY --from=build /app/apps/web/dist /srv
USER nobody

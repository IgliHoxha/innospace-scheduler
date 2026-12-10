# syntax=docker/dockerfile:1

# ---- Dependencies ----
FROM node:22-alpine AS deps
WORKDIR /app
# Scripts off: every native module is prebuilt, and npm 10 would compile the driver.
COPY package.json package-lock.json ./
# The npm cache outlives this layer, so a lockfile change refetches only what moved.
RUN --mount=type=cache,target=/root/.npm npm ci --ignore-scripts

# ---- Build ----
FROM node:22-alpine AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ENV NEXT_TELEMETRY_DISABLED=1
# Next keeps its compiler cache here, so a rebuild recompiles only what changed.
# Its own id, one build at a time: every app on the builder mounts this path, and a shared cache mixed their modules.
RUN --mount=type=cache,id=innospace-scheduler-next,target=/app/.next/cache,sharing=locked npm run build

# ---- Runtime ----
FROM node:22-alpine AS runner
WORKDIR /app
# su-exec lets the entrypoint drop from root to "node" after fixing volume perms.
RUN apk add --no-cache su-exec
ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=4001
ENV HOSTNAME=0.0.0.0
ENV DATA_FILE=/app/data/scheduler.db

RUN mkdir -p /app/data && chown -R node:node /app

COPY --from=builder --chown=node:node /app/.next/standalone ./
COPY --from=builder --chown=node:node /app/.next/static ./.next/static
COPY --from=builder --chown=node:node /app/public ./public
# Fail the build if the traced sqlite binary ever stops loading.
RUN node -e "new (require('better-sqlite3'))(':memory:').close()"
COPY --chown=node:node --chmod=755 docker-entrypoint.sh /app/docker-entrypoint.sh

# Starts as root so the entrypoint can chown a fresh volume before dropping to "node".
VOLUME ["/app/data"]
EXPOSE 4001
ENTRYPOINT ["/app/docker-entrypoint.sh"]
CMD ["node", "server.js"]

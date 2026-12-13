# syntax=docker/dockerfile:1
# One Dockerfile for the monorepo; pick a service with --target (sync | web | migrate).
# Build context is the repository root.

FROM node:24-slim AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH NEXT_TELEMETRY_DISABLED=1
# openssl is needed by Prisma's schema engine (migrations).
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/* \
  && corepack enable
WORKDIR /repo

# ---- install + build everything once ----
FROM base AS build
COPY . .
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile
RUN pnpm turbo run build
RUN pnpm --filter @paircode/sync deploy --prod --legacy /out/sync

# ---- one-off: apply Prisma migrations, then exit ----
FROM build AS migrate
WORKDIR /repo/packages/db
CMD ["pnpm", "exec", "prisma", "migrate", "deploy"]

# ---- sync server ----
FROM node:24-slim AS sync
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /out/sync ./
USER node
# 4000: WebSocket + /healthz (public). 9464: Prometheus /metrics (private).
EXPOSE 4000 9464
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.SYNC_PORT||4000)+'/healthz').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "dist/index.js"]

# ---- web (Next.js standalone output) ----
FROM node:24-slim AS web
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0 PORT=3000
WORKDIR /app
COPY --from=build --chown=node:node /repo/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /repo/apps/web/.next/static ./apps/web/.next/static
# Standalone output leaves out public/ (the code runner's sandbox scripts live there).
COPY --from=build --chown=node:node /repo/apps/web/public ./apps/web/public
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "apps/web/server.js"]

# ---- load test: the driver and the sync instances it starts, in one Linux container ----
# `docker compose --profile load run --rm load` (see docs/results.md). Not a production image.
FROM build AS load
ENV NODE_ENV=production
WORKDIR /repo/load-tests
ENTRYPOINT ["node", "dist/run.js"]

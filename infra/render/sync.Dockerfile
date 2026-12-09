# syntax=docker/dockerfile:1
# Render: the sync server. It applies pending Prisma migrations, then starts. On Render's
# free plan there is no pre-deploy step, so this is where migrations run (they are
# idempotent, and Postgres advisory locks stop two starting instances from racing).
# On a paid plan you can move `prisma migrate deploy` to preDeployCommand instead.
# Build context: the repository root.

FROM node:24-slim
# openssl: needed by Prisma's schema engine (migrations). corepack: provides pnpm.
RUN apt-get update && apt-get install -y --no-install-recommends openssl ca-certificates   && rm -rf /var/lib/apt/lists/*   && corepack enable   && mkdir /repo && chown node:node /repo
# Build and run as the unprivileged user (no chown of node_modules afterwards).
USER node
ENV PNPM_HOME=/home/node/.pnpm PATH=/home/node/.pnpm:$PATH
WORKDIR /repo
COPY --chown=node:node . .
RUN pnpm install --frozen-lockfile
RUN pnpm turbo run build --filter=@paircode/sync...
ENV NODE_ENV=production
EXPOSE 10000
CMD ["sh", "-c", "cd /repo/packages/db && pnpm exec prisma migrate deploy && cd /repo/apps/sync && exec node dist/index.js"]

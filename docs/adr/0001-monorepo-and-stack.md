# ADR 0001: Monorepo layout and Phase 0 tool versions

Date: 2026-12-01 · Status: accepted

## Context

The spec asks for a pnpm + Turborepo monorepo in TypeScript, using the latest stable versions at build time.

## Decision

- pnpm workspaces (`apps/*`, `packages/*`) + Turborepo. Shared packages compile to `dist/` with `tsc`; apps depend on them via `workspace:*`.
- Next.js 16 (App Router, Turbopack), React 19, Tailwind CSS 4, shadcn/ui (initialised, no components yet).
- Prisma 7 with the `prisma-client` generator and the `@prisma/adapter-pg` driver adapter. Connection URL is in `prisma.config.ts`.
- Vitest 5 for unit tests; ESLint flat config with typescript-eslint `strict` (bans `any`).
- One multi-target Dockerfile (`infra/docker/Dockerfile`: `migrate`, `sync`, `web`).

## Deliberate version holds

- **TypeScript 6.0, not 7.0**: typescript-eslint 8 supports TypeScript `<6.1`. Revisit when it supports 7.
- **ESLint 9, not 10**: `eslint-config-next` depends on plugins (import, react, jsx-a11y) that don't yet declare ESLint 10 support.
- **Prisma 7.10, not 8.0**: npm's `latest` tag for `prisma` points to an 8.0 release candidate; we use the newest stable.
- **pnpm 10.18** (installed locally) rather than 12, to avoid an untested major jump; pinned via `packageManager`.

## Consequences

Upgrading any held tool is a one-line change plus a full CI run.

## Amendment (2026-12-03): SeaweedFS instead of MinIO for local S3

MinIO no longer publishes public Docker images (`minio/minio` and `minio/mc` are gone from Docker Hub and Quay), so `docker compose up` failed. Local object storage is now SeaweedFS (`chrislusf/seaweedfs`, Apache-2.0) with its S3 gateway on port 8333, plus a one-off `amazon/aws-cli` container that creates the `paircode` bucket. The app only talks S3, so production can still use Cloudflare R2 as the spec says.

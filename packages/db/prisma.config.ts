import { existsSync } from "node:fs";
import path from "node:path";
import { defineConfig } from "prisma/config";

// Local development: read DATABASE_URL from the repository root .env (CI/Docker set it directly).
const rootEnv = path.join(import.meta.dirname, "../../.env");
if (!process.env.DATABASE_URL && existsSync(rootEnv)) process.loadEnvFile(rootEnv);

// Prisma 7 no longer reads the connection URL from schema.prisma.
// `prisma generate` and `prisma validate` don't connect, so a placeholder is fine there.
export default defineConfig({
  schema: "prisma/schema.prisma",
  migrations: { path: "prisma/migrations" },
  datasource: {
    url:
      process.env.DATABASE_URL ?? "postgresql://placeholder:placeholder@localhost:5432/placeholder",
  },
});

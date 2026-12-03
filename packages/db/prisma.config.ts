import { defineConfig } from "prisma/config";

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

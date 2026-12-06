import "server-only";
import { createPrismaClient, type PrismaClient } from "@paircode/db";

// One client per server process; reused across hot reloads in development.
const globalForDb = globalThis as unknown as { paircodeDb?: PrismaClient };

export function db(): PrismaClient {
  globalForDb.paircodeDb ??= createPrismaClient();
  return globalForDb.paircodeDb;
}

import path from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: {
    alias: {
      // `server-only` throws outside React Server Components; tests run in plain Node.
      "server-only": path.join(import.meta.dirname, "test/stubs/empty.ts"),
      "@": import.meta.dirname,
    },
  },
  test: {
    include: ["test/**/*.test.ts"],
  },
});

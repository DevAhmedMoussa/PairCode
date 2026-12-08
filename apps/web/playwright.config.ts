import os from "node:os";
import path from "node:path";
import { defineConfig, devices } from "@playwright/test";

/**
 * End-to-end tests: real browsers against the real web app and sync server (spec Phase 3:
 * co-editing, follow mode, offline merge; plus per-user undo).
 *
 * Needs Postgres with migrations applied, and the root .env (locally) or the same variables
 * (CI): DATABASE_URL, SYNC_JWT_SECRET, AUTH_SECRET, AUTH_DEV_LOGIN=true. The web app runs
 * in dev mode because the dev login (how tests sign in) refuses production.
 */
const CI = Boolean(process.env.CI);

export default defineConfig({
  testDir: "./e2e",
  // Outside apps/web: the Next dev server watches this folder, and every trace or screenshot
  // written inside it triggers a full page reload (the first run reloaded 267 times).
  outputDir: process.env.PW_OUTPUT_DIR ?? path.join(os.tmpdir(), "paircode-e2e", "results"),
  timeout: 120_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: CI ? 1 : 0,
  reporter: CI
    ? [
        ["list"],
        ["html", { open: "never", outputFolder: path.join(os.tmpdir(), "paircode-e2e", "report") }],
      ]
    : "list",
  use: {
    baseURL: "http://localhost:3000",
    trace: "retain-on-failure",
    ...devices["Desktop Chrome"],
  },
  webServer: [
    {
      command: "pnpm --filter @paircode/sync exec tsx --env-file-if-exists=../../.env src/index.ts",
      url: "http://localhost:4000/healthz",
      reuseExistingServer: !CI,
      timeout: 60_000,
    },
    {
      command: "pnpm --filter @paircode/web dev",
      url: "http://localhost:3000/api/health",
      reuseExistingServer: !CI,
      timeout: 180_000,
    },
  ],
});

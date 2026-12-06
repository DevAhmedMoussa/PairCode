// Runs the Next CLI with the repository-root .env loaded (used by `pnpm dev` only: production
// builds must not pick up dev settings such as AUTH_DEV_LOGIN, which refuses production).
//
// Why not next.config.ts? @next/env caches its first load (apps/web, which has no .env), so
// loading another file from the config is silently ignored. Why not `node --env-file`? Next
// forwards node flags to its workers via NODE_OPTIONS, where that flag is not allowed.
// Variables already set (Docker, CI) win over the file.
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

const envFile = path.resolve(import.meta.dirname, "../../../.env");
if (existsSync(envFile)) process.loadEnvFile(envFile);

const nextBin = createRequire(import.meta.url).resolve("next/dist/bin/next");
const child = spawn(process.execPath, [nextBin, ...process.argv.slice(2)], { stdio: "inherit" });
child.on("exit", (code, signal) => {
  if (signal) process.kill(process.pid, signal);
  else process.exit(code ?? 1);
});
for (const sig of ["SIGINT", "SIGTERM"]) process.on(sig, () => child.kill(sig));

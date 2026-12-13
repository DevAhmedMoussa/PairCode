import path from "node:path";
import type { NextConfig } from "next";

// The root .env is loaded by the dev/build scripts (node --env-file-if-exists), not here:
// @next/env caches its first load (apps/web, which has no .env), so loading it from this
// file is silently ignored. Docker and CI set real environment variables instead.

const nextConfig: NextConfig = {
  // Self-contained server bundle for the Docker image.
  output: "standalone",
  // Trace files from the monorepo root so workspace packages are included.
  outputFileTracingRoot: path.join(import.meta.dirname, "../.."),
  // Plain Node packages: load them at runtime instead of bundling. yjs must exist once per
  // process (it warns, and instanceof checks break, if each route bundles its own copy).
  serverExternalPackages: ["pg", "@prisma/adapter-pg", "yjs"],
  // Dev only: lets a second browser profile use http://127.0.0.1:3000 (separate cookies)
  // for local two-person testing next to http://localhost:3000.
  allowedDevOrigins: ["127.0.0.1"],
  // The runner sandbox has an opaque origin, so its workers fetch our /runner/ assets
  // (worker script, pyflakes wheel) cross-origin. They hold nothing secret.
  async headers() {
    return [
      {
        source: "/runner/:file(.*\\.(?:js|whl))",
        headers: [
          { key: "access-control-allow-origin", value: "*" },
          { key: "cross-origin-resource-policy", value: "cross-origin" },
        ],
      },
    ];
  },
  turbopack: {
    resolveAlias: {
      // y-monaco (last released 2024) deep-imports this path, which monaco-editor >= 0.56
      // no longer exposes under it. Point it at the same file under the new layout so
      // there is exactly one Monaco instance. See docs/adr/0002-sync-protocol.md.
      "monaco-editor/esm/vs/editor/editor.api.js": "monaco-editor/editor/editor.api.js",
    },
  },
};

export default nextConfig;

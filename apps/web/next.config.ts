import path from "node:path";
import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // Self-contained server bundle for the Docker image.
  output: "standalone",
  // Trace files from the monorepo root so workspace packages are included.
  outputFileTracingRoot: path.join(import.meta.dirname, "../.."),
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

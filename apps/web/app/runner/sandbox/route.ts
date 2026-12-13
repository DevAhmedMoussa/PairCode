import { publicOrigin, runnerCsp } from "@/lib/server/runner-csp";

/** The runner's sandbox page. See lib/server/runner-csp.ts and docs/adr/0008. */
export function GET(req: Request): Response {
  const origin = publicOrigin(req);
  const html = `<!doctype html><meta charset="utf-8"><title>PairCode runner</title><script src="${origin}/runner/sandbox.js"></script>`;
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": runnerCsp(origin),
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    },
  });
}

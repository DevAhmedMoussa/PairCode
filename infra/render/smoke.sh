#!/usr/bin/env bash
# Smoke test of a deployed PairCode (ADR 0007/0008). Usage:
#   WEB_URL=https://paircode-web.onrender.com SYNC_URL=https://paircode-sync.onrender.com infra/render/smoke.sh
# Free Render services sleep: the first request may take about a minute.
set -uo pipefail
WEB="${WEB_URL:?set WEB_URL}"
SYNC="${SYNC_URL:?set SYNC_URL}"
failures=0
check() { # name, expected, actual
  if [[ "$3" == *"$2"* ]]; then echo "ok   $1"; else echo "FAIL $1 (expected '$2', got '$3')"; failures=$((failures + 1)); fi
}
ws_status() { # origin
  curl -s -o /dev/null -w "%{http_code}" --max-time 10 --http1.1 \
    -H "Connection: Upgrade" -H "Upgrade: websocket" -H "Sec-WebSocket-Version: 13" \
    -H "Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==" -H "Origin: $1" "$SYNC/project:smoke" || true
}

check "web is up" '"status":"ok"' "$(curl -s --max-time 120 "$WEB/api/health")"
check "sync is up" '"status":"ok"' "$(curl -s --max-time 120 "$SYNC/healthz")"
check "sync refuses a foreign origin" "401" "$(ws_status https://evil.example)"
check "sync accepts the site's origin" "101" "$(ws_status "$WEB")"
check "sync tokens need sign-in" "401" "$(curl -s -o /dev/null -w "%{http_code}" "$WEB/api/projects/x/ws-token")"
csp="$(curl -s -D - -o /dev/null "$WEB/runner/sandbox" | tr -d '\r' | grep -i '^content-security-policy:')"
check "runner sandbox: no network but its assets" "connect-src $WEB/runner/ https://cdn.jsdelivr.net/pyodide/" "$csp"
check "runner sandbox: only our pages may embed it" "frame-ancestors $WEB" "$csp"
check "runner scripts are deployed" "200" "$(curl -s -o /dev/null -w "%{http_code}" "$WEB/runner/worker.js")"

if ((failures)); then echo "$failures check(s) failed"; exit 1; fi
echo "all checks passed"

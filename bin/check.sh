#!/usr/bin/env bash
# pi-web-tools preflight — proves what this host can and cannot search.
#
# Usage:  bin/check.sh [--live]
#   --live  also spends ~$0.007 on one real Exa query (off by default)
#
# Exit code: 0 when every configured layer works, 1 when something is broken.
set -uo pipefail

AGENT_DIR="${PI_CODING_AGENT_DIR:-$HOME/.pi/agent}"
KEY_FILE="$AGENT_DIR/secrets/exa.key"
DOCS_CX="${PI_WEB_CSE_DOCS:-530eb536b908442e0}"
SCI_CX="${PI_WEB_CSE_SCIENCE:-55f6c8249652248cd}"
# SearXNG may come from the env or from per-host <agentDir>/web-tools.json.
SX="${PI_WEB_SEARXNG_URL:-$(python3 -c "import json,sys;print(json.load(open('$AGENT_DIR/web-tools.json')).get('searxngUrl',''))" 2>/dev/null)}"
UA="Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/126 Safari/537.36"
LIVE=0
[ "${1:-}" = "--live" ] && LIVE=1

fail=0
ok()   { printf "  \033[32mok\033[0m    %-26s %s\n" "$1" "${2:-}"; }
bad()  { printf "  \033[31mFAIL\033[0m  %-26s %s\n" "$1" "${2:-}"; fail=1; }
skip() { printf "  \033[90mskip\033[0m  %-26s %s\n" "$1" "${2:-}"; }

printf "\npi-web-tools preflight on %s\n\n" "$(hostname -s 2>/dev/null || hostname)"

# 1. Exa key ---------------------------------------------------------------
if [ -n "${EXA_API_KEY:-}" ]; then
  ok "exa key" "from EXA_API_KEY env"
elif [ -r "$KEY_FILE" ]; then
  perms=$(stat -c '%a' "$KEY_FILE" 2>/dev/null || stat -f '%Lp' "$KEY_FILE" 2>/dev/null)
  if [ "$perms" = "600" ]; then ok "exa key" "file $KEY_FILE (0600)"
  else bad "exa key" "file $KEY_FILE has mode $perms — chmod 600"; fi
else
  bad "exa key" "missing: export EXA_API_KEY or write $KEY_FILE (chmod 600)"
fi

# 2. Exa reachability ------------------------------------------------------
exa=$(curl -sS -m 10 -o /dev/null -w '%{http_code}' https://api.exa.ai/ 2>/dev/null || echo 000)
case "$exa" in
  000) bad "exa reachable" "no response from api.exa.ai" ;;
  *)   ok  "exa reachable" "HTTP $exa" ;;
esac

# 3. Programmable Search engines ------------------------------------------
cse_probe() { # $1 label, $2 cx
  local body token
  body=$(curl -sSL -m 12 -A "$UA" "https://www.google.com/cse/cse.js?cx=$2" 2>/dev/null)
  token=$(printf '%s' "$body" | grep -oE '"cse_token"[[:space:]]*:[[:space:]]*"[^"]{10,}' | head -1)
  if [ -n "$token" ]; then ok "$1" "cx=$2 token acquired"
  else bad "$1" "cx=$2 — no cse_token (bad/expired engine id?)"; fi
}
cse_probe "google cse: docs"    "$DOCS_CX"
cse_probe "google cse: science" "$SCI_CX"

# 4. Optional SearXNG ------------------------------------------------------
if [ -z "$SX" ]; then
  skip "searxng" "PI_WEB_SEARXNG_URL unset — paper_search uses the CSE alone"
else
  code=$(curl -sS -m 8 -o /dev/null -w '%{http_code}' "$SX/search?q=x&format=json" 2>/dev/null || echo 000)
  [ "$code" = "200" ] && ok "searxng" "$SX" || bad "searxng" "$SX unreachable (HTTP $code) — LAN-only service"
fi

# 5. Optional live spend ---------------------------------------------------
if [ "$LIVE" = "1" ]; then
  key="${EXA_API_KEY:-$(cat "$KEY_FILE" 2>/dev/null)}"
  if [ -n "$key" ]; then
    started=$(date +%s)
    resp=$(curl -sS -m 40 -X POST https://api.exa.ai/search \
      -H "Content-Type: application/json" -H "x-api-key: $key" \
      -d '{"query":"pi coding agent","objective":"preflight check","type":"auto","contents":{"highlights":true}}' 2>/dev/null)
    n=$(printf '%s' "$resp" | grep -o '"url"' | wc -l | tr -d ' ')
    elapsed=$(( $(date +%s) - started ))
    if [ "${n:-0}" -gt 0 ]; then ok "live exa query" "$n results in ${elapsed}s"
    else bad "live exa query" "$(printf '%s' "$resp" | head -c 160)"; fi
  fi
fi

printf "\n"
if [ "$fail" = "0" ]; then echo "All configured layers work on this host."; else echo "One or more layers are broken — see FAIL lines above."; fi
exit "$fail"

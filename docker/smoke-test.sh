#!/usr/bin/env bash
# Starts docker-compose.yml from an existing image, uses it like a new user would, and removes it again.
set -euo pipefail
cd "$(dirname "$0")/.."

settings=$(mktemp)
printf 'POSTGRES_PASSWORD=%s\nEVENTSCHEMA_DB_PASSWORD=%s\nEVENTSCHEMA_PORT=%s\n' \
  "$(openssl rand -hex 24)" "$(openssl rand -hex 24)" "${PORT:-18080}" >"$settings"
compose() { docker compose --project-name eventschema-smoke --env-file "$settings" "$@"; }
finish() {
  status=$?
  [[ $status -eq 0 ]] || compose logs --tail 50
  compose down --volumes >/dev/null 2>&1
  rm -f "$settings"
  exit $status
}
trap finish EXIT

compose up --detach --wait --no-build
base="http://127.0.0.1:${PORT:-18080}"
admin() { compose run --rm api node dist/admin.js "$@" 2>/dev/null | tail -1; }
acme=$(admin create-organisation acme)
rival=$(admin create-organisation rival)

# Prints the status of a request: status <key> <method> <path> [body]
status() {
  curl --silent --output /dev/null --write-out '%{http_code}' --request "$2" \
    --header "authorization: Bearer $1" --header 'content-type: application/json' \
    ${4:+--data "$4"} "$base$3"
}
expect() {
  local wanted=$1 got
  shift
  got=$(status "$@")
  [[ $got == "$wanted" ]] && echo "ok   $2 $3 → $got" && return
  echo "FAIL $2 $3 → $got instead of $wanted"
  return 1
}
schema='{"event":"commerce/order.created","source":{"type":"object","properties":{"id":{"type":"string"}},"required":["id"]}}'
breaking='{"source":{"type":"object","properties":{"id":{"type":"integer"}},"required":["id"]}}'
event=/v1/schemas/commerce%2Forder.created
expect 201 "$acme" POST /v1/schemas "$schema"
expect 409 "$acme" POST "$event/versions" "$breaking"
expect 200 "$acme" GET "$event"
expect 404 "$rival" GET "$event"
expect 401 wrong GET "$event"
curl --fail --silent --header 'accept: text/html' "$base/schemas" | grep --quiet '<div id="root">'
echo "ok   the dashboard is served"

compose restart api >/dev/null 2>&1
compose up --detach --wait --no-build >/dev/null 2>&1
expect 200 "$acme" GET "$event"
echo "The stack works."

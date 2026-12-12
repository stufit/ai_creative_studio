#!/usr/bin/env bash
# Start the whole development stack in one terminal: Local Inference Worker (local mode only), NestJS API, BullMQ worker
# and the Next.js web, all on loopback. Usage:
#
#   scripts/dev-local.sh local    # real MLX models through services/local-inference, FFmpeg renders
#   scripts/dev-local.sh mock     # mock providers only (no GPU), same API/worker/web
#
# Needs .env (ACS_STORE=prisma, ACS_QUEUE=bullmq, DATABASE_URL, REDIS_URL). PostgreSQL and Redis must already be up
# (`pnpm db:up`); this script never starts or stops Docker. Logs: .data/dev-logs/<name>.log. Ctrl-C (or SIGTERM) stops
# exactly the PIDs this script started — never a pattern kill. Nothing reads stdin.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
MODE="${1:-}"
case "$MODE" in local|mock) ;; *) echo "usage: $0 local|mock" >&2; exit 2 ;; esac
cd "$ROOT"
[ -f .env ] || { echo ".env is missing (cp .env.example .env)" >&2; exit 2; }
set -a; . ./.env; set +a

export ACS_INFERENCE="$MODE"
export ACS_LOCAL_HOME="${ACS_LOCAL_HOME:-$HOME/AIStudio}"
export ACS_LOCAL_INFERENCE_PORT="${ACS_LOCAL_INFERENCE_PORT:-8190}"
API_PORT="${API_PORT:-4000}"
WEB_PORT="${WEB_PORT:-3100}"
LOGS="$ROOT/.data/dev-logs"; mkdir -p "$LOGS"
PIDS=()

say() { printf '[dev-local] %s\n' "$*"; }
cleanup() {
  trap - EXIT INT TERM
  for pid in "${PIDS[@]:-}"; do
    [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null && { say "stopping pid $pid"; kill -TERM "$pid" 2>/dev/null || true; }
  done
  wait 2>/dev/null || true
}
trap cleanup EXIT INT TERM

wait_http() { # url seconds
  local url="$1" n="$2"
  for _ in $(seq 1 "$n"); do curl -fsS -m 2 "$url" >/dev/null 2>&1 && return 0; sleep 1; done
  return 1
}
tcp_open() { (exec 3<>"/dev/tcp/127.0.0.1/$1") 2>/dev/null; }

# 1. Dependencies that this script does not manage.
pg_port="$(printf '%s' "${DATABASE_URL:-}" | sed -nE 's#.*@[^:/]+:([0-9]+)/.*#\1#p')"; pg_port="${pg_port:-5432}"
redis_port="$(printf '%s' "${REDIS_URL:-redis://127.0.0.1:6379}" | sed -nE 's#.*:([0-9]+).*#\1#p')"
tcp_open "$pg_port" || { echo "PostgreSQL is not reachable on 127.0.0.1:$pg_port (start it with pnpm db:up)" >&2; exit 3; }
tcp_open "$redis_port" || { echo "Redis is not reachable on 127.0.0.1:$redis_port (start it with pnpm db:up)" >&2; exit 3; }
for port in "$API_PORT" "$WEB_PORT"; do tcp_open "$port" && { echo "port $port is already in use" >&2; exit 3; }; done

# 2. Local Inference Worker (local mode). One per ACS_LOCAL_HOME; GPU concurrency 1 is enforced by the worker itself.
if [ "$MODE" = local ]; then
  export ACS_LOCAL_INFERENCE_URL="${ACS_LOCAL_INFERENCE_URL:-http://127.0.0.1:$ACS_LOCAL_INFERENCE_PORT}"
  case "$ACS_LOCAL_INFERENCE_URL" in http://127.0.0.1:*|http://localhost:*|http://\[::1\]:*) ;; *) echo "ACS_LOCAL_INFERENCE_URL must be loopback" >&2; exit 2 ;; esac
  if [ -z "${ACS_LOCAL_INFERENCE_TOKEN:-}" ]; then
    # A per-machine development token outside the repository (0600), shared by the worker and the Node processes.
    tok="$ACS_LOCAL_HOME/run/dev-inference-token"
    mkdir -p "$ACS_LOCAL_HOME/run"
    [ -s "$tok" ] || (umask 077; openssl rand -hex 32 > "$tok")
    ACS_LOCAL_INFERENCE_TOKEN="$(cat "$tok")"; export ACS_LOCAL_INFERENCE_TOKEN
  fi
  busy="$(ps -axo pid=,command= | grep -E 'services/local-inference/runners/|acs_worker|acs-worker' | grep -v grep || true)"
  if [ -n "$busy" ]; then echo "another inference worker or runner is running; wait for it or stop it by PID:" >&2; echo "$busy" >&2; exit 3; fi
  tcp_open "$ACS_LOCAL_INFERENCE_PORT" && { echo "port $ACS_LOCAL_INFERENCE_PORT is already in use" >&2; exit 3; }
  [ -x services/local-inference/.venv/bin/acs-worker ] || { echo "run: (cd services/local-inference && uv sync)" >&2; exit 2; }
  say "inference worker → $LOGS/inference.log"
  (cd services/local-inference && exec .venv/bin/acs-worker) >"$LOGS/inference.log" 2>&1 </dev/null &
  PIDS+=("$!")
  wait_http "$ACS_LOCAL_INFERENCE_URL/v1/health/live" 60 || { echo "inference worker did not start (see $LOGS/inference.log)" >&2; exit 4; }
  say "inference worker ready on $ACS_LOCAL_INFERENCE_URL"
else
  unset ACS_LOCAL_INFERENCE_URL
fi

# 3. API (enqueues), BullMQ worker (executes DAG nodes, calls the inference worker), web.
say "api → $LOGS/api.log"
node --import tsx apps/api/src/main.ts >"$LOGS/api.log" 2>&1 </dev/null &
PIDS+=("$!")
wait_http "http://127.0.0.1:$API_PORT/v1/health" 90 || { echo "API did not start (see $LOGS/api.log)" >&2; exit 4; }
say "worker → $LOGS/worker.log"
node --import tsx apps/worker/src/main.ts >"$LOGS/worker.log" 2>&1 </dev/null &
PIDS+=("$!")
say "web → $LOGS/web.log"
(cd apps/web && ACS_API_URL="http://127.0.0.1:$API_PORT" exec ./node_modules/.bin/next dev -p "$WEB_PORT" -H 127.0.0.1) >"$LOGS/web.log" 2>&1 </dev/null &
PIDS+=("$!")
wait_http "http://127.0.0.1:$WEB_PORT/" 120 || say "web is still compiling (see $LOGS/web.log)"

say "mode=$MODE  web http://127.0.0.1:$WEB_PORT  api http://127.0.0.1:$API_PORT/v1/health  pids ${PIDS[*]}"
curl -fsS -m 3 "http://127.0.0.1:$API_PORT/v1/health" || true; echo
printf '%s\n' "${PIDS[@]}" > "$ROOT/.data/dev-local.pids"
# Exit (and stop the rest) as soon as any of the processes exits.
while :; do
  for pid in "${PIDS[@]}"; do kill -0 "$pid" 2>/dev/null || { say "process $pid exited"; exit 1; }; done
  sleep 2
done

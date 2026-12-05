#!/usr/bin/env bash
# LOCAL LOAD TESTS: runs every k6 script against a local API and saves the
# summaries in test-results/. Expects the local stack from tests/load/local/README.md
# (Postgres with the migrations, the auth stub and `node server.js` on :5000).
#   INVENTA_PROXY_SECRET=... SERVER_PID=<pid of node server.js> bash tests/load/local/run-all.sh
# SKIP_SOAK=1 leaves out the 30-minute soak test. SOAK_MINUTES changes its length.
set -u
cd "$(dirname "$0")/../../.."
mkdir -p test-results
: "${SUPABASE_DB_URL:?set SUPABASE_DB_URL to the local database}"
: "${INVENTA_PROXY_SECRET:?set INVENTA_PROXY_SECRET to the value the server uses}"
KEY=$(node -e "console.log(require('./tests/load/local/.accounts.json')[0].apiKey)")

# Server memory every 10 s (soak evidence: a leak shows as steady growth).
if [ -n "${SERVER_PID:-}" ]; then
  ( echo "time,rss_mb,cpu_percent"
    while kill -0 "$SERVER_PID" 2>/dev/null; do
      rss=$(ps -o rss= -p "$SERVER_PID" | tr -d ' '); cpu=$(ps -o %cpu= -p "$SERVER_PID" | tr -d ' ')
      echo "$(date -u +%H:%M:%S),$((rss / 1024)),$cpu"
      sleep 10
    done ) > test-results/server-memory.csv &
  MEM_PID=$!
fi

run() { echo; echo "=== $* ($(date -u +%H:%M:%S) UTC)"; k6 run -q "$@" | sed -n '/^[A-Z].*test/,$p'; }
reseed() { node tests/load/local/seed.mjs > /dev/null; } # fresh monthly allowances between runs

reseed
run tests/load/smoke.js
run tests/load/load.js
run -e STAGES=smoke -e PROXY_SECRET="$INVENTA_PROXY_SECRET" tests/load/endpoints.js
run -e STAGES=load -e PROXY_SECRET="$INVENTA_PROXY_SECRET" tests/load/endpoints.js
run tests/load/stress.js
reseed
run -e STAGES=stress -e PROXY_SECRET="$INVENTA_PROXY_SECRET" tests/load/endpoints.js
run tests/load/spike.js
reseed
run -e STAGES=spike -e PROXY_SECRET="$INVENTA_PROXY_SECRET" tests/load/endpoints.js
sleep 61 # empty rate-limit window
run tests/load/rate-limit.js
run -e API_KEY="$KEY" tests/load/daas-catalog.js
if [ -z "${SKIP_SOAK:-}" ]; then
  reseed
  run -e STAGES=soak -e PROXY_SECRET="$INVENTA_PROXY_SECRET" tests/load/endpoints.js
fi
[ -n "${MEM_PID:-}" ] && kill "$MEM_PID"
echo "done $(date -u +%H:%M:%S) UTC"

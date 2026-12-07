# Local load-test stack

Runs every k6 script against the real API on your own machine, with a local Postgres
standing in for Supabase. Nothing here touches the deployed API or the Supabase project.

## 1. Database

Use any local Postgres 15+ (Docker: `docker run -p 5433:5432 -e POSTGRES_HOST_AUTH_METHOD=trust postgres:16`).

```bash
createdb -h localhost -p 5433 -U postgres inventa
psql -h localhost -p 5433 -U postgres -d inventa -f tests/load/local/supabase-stand-ins.sql
for f in supabase/migrations/*.sql; do psql -h localhost -p 5433 -U postgres -d inventa -f "$f"; done
```

`supabase-stand-ins.sql` creates the few Supabase schemas the migrations expect
(`auth.users`, `auth.sessions`, `storage.buckets` and the `anon` and `authenticated`
roles).

## 2. Environment

```bash
export SUPABASE_DB_URL=postgres://postgres@localhost:5433/inventa
export SUPABASE_URL=http://127.0.0.1:54399 SUPABASE_PUBLISHABLE_KEY=local-stub SUPABASE_SECRET_KEY=local-stub
export INVENTA_PROXY_SECRET=local-load-test-proxy-secret-0123456789 PORT=5000
export PAYMONGO_MODE=test PAYMONGO_SECRET_KEY=sk_test_localloadtestonly PAYMONGO_WEBHOOK_SECRET=whsk_local_load_test
export PAYMENT_CHECKOUT_INITIATION_HOLD=true DATA_PROJECT_ID=inventaapi-staging DASHBOARD_URL=http://localhost:3000
```

The PayMongo values are fake, test-mode only, so no checkout can reach PayMongo.
`INVENTA_PROXY_SECRET` lets k6 give each virtual user its own client IP. Without it,
all users share one IP and the per-IP limits (300/min, 60/min) would answer most
requests with `429`.

## 3. Seed, start, run

```bash
node tests/load/local/seed.mjs          # 300 products, 50 Pro Max customers, 1 admin
node tests/load/local/auth-stub.mjs &   # stands in for Supabase Auth's /auth/v1/user
node server.js & echo $! > /tmp/server.pid
SERVER_PID=$(cat /tmp/server.pid) bash tests/load/local/run-all.sh   # about 75 minutes; SKIP_SOAK=1 for about 40
```

Results go to `test-results/`: one `.txt` and one `.json` per script, and
`server-memory.csv` (the server's memory and CPU every 10 s).

The seed script refuses to run unless `SUPABASE_DB_URL` points at localhost. The auth
stub accepts only the tokens the seed script writes to `.accounts.json`. That file is
git-ignored.

## Deployed runs

The page scripts (`smoke`, `load`, `stress`, `spike`) need nothing else:

```bash
k6 cloud run -e BASE_URL=https://inventa-api-theta.vercel.app -e PROFILE=live tests/load/load.js
```

`endpoints.js` needs real accounts. Create test customers on the live site, then put
their tokens and keys in a file shaped like `.accounts.json`, and pass
`-e ACCOUNTS=path/to/file.json`. Never set `PROXY_SECRET` against the deployed API.
Without it, the deployed per-IP limits apply as they would for real users. Run it
from Grafana Cloud (Singapore), not a home connection: test 2.4 in
`docs/TEST-RESULTS.txt` showed that a mobile hotspot, not the API, was the bottleneck.

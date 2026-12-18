#!/usr/bin/env bash
# LOCAL DEVELOPMENT ONLY: fresh database "pointage_dev" + PostgREST + devstack server.
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
MIGRATIONS=$([ "${LEGACY:-0}" = 1 ] && echo 0 || echo 1) DB=pointage_dev "$here/../supabase/local/reset.sh"
# LEGACY=1: database left in its current production shape (no migrations), to test the step-0 app before migrating.
if [ "${LEGACY:-0}" = 1 ]; then seed="$here/seed-legacy.sql"; else seed="$here/seed.sql"; fi
psql -h /tmp -p 54329 -U postgres -d pointage_dev -v ON_ERROR_STOP=1 -q -f "$seed"
pkill -f "bin/postgrest" 2>/dev/null || true; pkill -f "devstack/server.mjs" 2>/dev/null || true
for i in $(seq 1 20); do pgrep -f "devstack/server.mjs|bin/postgrest" >/dev/null || break; sleep 0.2; done
rm -rf "$here/storage-files"
PGRST_DB_URI="postgres://authenticator:authenticator@127.0.0.1:54329/pointage_dev" PGRST_DB_SCHEMAS=public PGRST_DB_ANON_ROLE=anon \
PGRST_JWT_SECRET="local-dev-secret-local-dev-secret-0001" PGRST_SERVER_PORT=3000 PGRST_LOG_LEVEL=error \
  nohup "$here/bin/postgrest" > /tmp/postgrest.log 2>&1 &
cd "$here" && nohup node server.mjs > /tmp/devstack.log 2>&1 &
sleep 1.5; head -1 /tmp/devstack.log

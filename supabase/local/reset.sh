#!/usr/bin/env bash
# LOCAL TESTING ONLY: rebuilds a throwaway database "pointage_test" on a local
# Postgres (default port 54329) and applies stubs, the assumed baseline,
# legacy sample rows, then every migration in order.
set -euo pipefail
PGOPTS=(-h "${PGHOST:-/tmp}" -p "${PGPORT:-54329}" -U "${PGUSER:-postgres}" -v ON_ERROR_STOP=1 -q)
DB=${DB:-pointage_test}
here=$(cd "$(dirname "$0")/.." && pwd)
psql "${PGOPTS[@]}" -d postgres -c "drop database if exists $DB with (force)" -c "create database $DB" >/dev/null
files=("$here"/local/00_supabase_stubs.sql "$here"/local/01_assumed_baseline.sql "$here"/local/02_legacy_sample.sql)
# MIGRATIONS=0 keeps the database in its assumed CURRENT production shape.
if [ "${MIGRATIONS:-1}" = 1 ]; then files+=("$here"/migrations/*.sql "$here"/local/03_test_helpers.sql); fi
for f in "${files[@]}"; do
  out=$(mktemp)
  if ! psql "${PGOPTS[@]}" -d "$DB" -f "$f" >"$out" 2>&1; then cat "$out"; echo "FAILED: $f"; exit 1; fi
  grep -v -E "NOTICE|^$" "$out" || true; rm -f "$out"
done
psql "${PGOPTS[@]}" -d "$DB" -c "create extension if not exists pgtap" >/dev/null
echo "Database $DB ready."

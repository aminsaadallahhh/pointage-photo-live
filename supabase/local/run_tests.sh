#!/usr/bin/env bash
# LOCAL TESTING ONLY: rebuild the throwaway database and run every pgTAP file.
set -euo pipefail
here=$(cd "$(dirname "$0")/.." && pwd)
"$here/local/reset.sh"
pg_prove -h "${PGHOST:-/tmp}" -p "${PGPORT:-54329}" -U "${PGUSER:-postgres}" -d "${DB:-pointage_test}" "$here"/tests/*.sql "$@"

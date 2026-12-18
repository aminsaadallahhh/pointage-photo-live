#!/usr/bin/env bash
# LOCAL TESTING ONLY: two devices send ENTRY for the same employee at the same moment.
# Expected: exactly one ENTRY stored, the other request refused.
set -uo pipefail
P=(-h "${PGHOST:-/tmp}" -p "${PGPORT:-54329}" -U postgres -d "${DB:-pointage_test}" -qAt)
U=$(psql "${P[@]}" -c "select tests.mk_user('race-$RANDOM@test.local')")
punch() {
  psql "${P[@]}" -v ON_ERROR_STOP=1 <<SQL 2>&1
begin;
select tests.login('$U');
select (public.clock_event('ENTRY', tests.photo('$U'))->'event'->>'event_type');
select pg_sleep($1);
commit;
SQL
}
punch 2 > /tmp/race1.log & sleep 0.3; punch 0 > /tmp/race2.log; wait
echo "device 1: $(tail -1 /tmp/race1.log)"; echo "device 2: $(grep -o 'ERROR.*' /tmp/race2.log || tail -1 /tmp/race2.log)"
n=$(psql "${P[@]}" -c "select count(*) from public.attendance_events where user_id = '$U' and event_type = 'ENTRY'")
s=$(psql "${P[@]}" -c "select count(*) from public.shifts where user_id = '$U'")
echo "ENTRY rows: $n, shifts: $s"
[ "$n" = 1 ] && [ "$s" = 1 ] && echo "PASS" || { echo "FAIL"; exit 1; }

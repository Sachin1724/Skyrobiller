#!/usr/bin/env bash
# Runs the migration and its checks on a throwaway Postgres container, including 2 computers issuing 100 invoices at once.
set -euo pipefail
cd "$(dirname "$0")/.."
name=skyro-sql-test
docker rm -f $name >/dev/null 2>&1 || true
docker run -d --name $name -e POSTGRES_PASSWORD=x postgres:16 >/dev/null
trap 'docker rm -f $name >/dev/null' EXIT
until docker exec $name pg_isready -U postgres -q; do sleep 1; done
sleep 2
psql() { docker exec -i $name psql -U postgres -q -v ON_ERROR_STOP=1 "$@"; }
psql < tests/stub_auth.sql
psql < migrations/0001_shared_numbering.sql
psql < tests/shared_numbering.test.sql
psql < migrations/0003_terminal_monitoring.sql
psql < tests/terminal_monitoring.test.sql
psql < migrations/0004_review_hardening.sql
psql < tests/review_hardening.test.sql

# Concurrency: two computers, 50 issues each, all at the same time
for who in a b; do
  ( for i in $(seq 1 50); do
      echo "set role authenticated; set test.uid = '00000000-0000-0000-0000-00000000000$who'; select issue_document('invoice', 'RC', '2026-11-24', 'R-$who-$i', null, '', 1, '{}');"
    done | psql >/dev/null ) &
done
wait
psql -At -c "select count(*), count(distinct number), max(seq) from documents where series = 'RC'" | {
  IFS='|' read n distinct top
  [ "$n" = 100 ] && [ "$distinct" = 100 ] && [ "$top" = 100 ] && echo "CONCURRENT OK: 100 issued, 100 distinct, no gaps" || { echo "CONCURRENT FAIL: $n $distinct $top"; exit 1; }
}

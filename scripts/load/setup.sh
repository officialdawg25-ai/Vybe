#!/usr/bin/env bash
# Builds a throwaway local database with every VYBE migration and made-up members, for measuring speed. Never production:
# it refuses any host but this machine. Usage: SCALE=1 scripts/load/setup.sh [dbname]     SCALE=1 is 500,000 members.
set -euo pipefail
cd "$(dirname "$0")/../.."
export PGHOST=127.0.0.1 PGUSER="${PGUSER:-postgres}"; DB="${1:-vybe_load}"; SCALE="${SCALE:-0.1}"
[ -z "${PGSERVICE:-}${PGHOSTADDR:-}" ] || { echo "Unset PGSERVICE and PGHOSTADDR first: this only runs on this machine."; exit 1; }
if psql -d postgres -Atc "select 1 from pg_database where datname = '$DB'" | grep -q 1; then echo "Database $DB exists. Drop it yourself or choose another name."; exit 1; fi
createdb "$DB"
q() { PGOPTIONS="-c client_min_messages=warning" psql -d "$DB" -q -v ON_ERROR_STOP=1 "$@" > /dev/null; }
q -f scripts/load/stubs.sql
for f in supabase/migrations/*.sql; do q -1 -f "$f" || { echo "failed: $f"; exit 1; }; done
q -v s="$SCALE" -f scripts/load/seed.sql
q -c "vacuum analyze"
echo "Ready: $DB (scale $SCALE)"

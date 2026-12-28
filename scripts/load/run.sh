#!/usr/bin/env bash
# Measures the local load database made by setup.sh. About a minute. Usage: scripts/load/run.sh [dbname]
set -euo pipefail
cd "$(dirname "$0")"
export PGHOST=127.0.0.1 PGUSER="${PGUSER:-postgres}" PGDATABASE="${1:-vybe_load}"; SECS="${SECS:-8}"
[ -z "${PGSERVICE:-}${PGHOSTADDR:-}" ] || { echo "Unset PGSERVICE and PGHOSTADDR first: this only runs on this machine."; exit 1; }
M=$(psql -Atc "select count(*) from profiles")
bench() { local out; out=$(pgbench -n -c "$2" -j 4 -T "$SECS" -D members="$M" -l --log-prefix="$T/$1$2" -f "$1.sql" 2>&1) || true
  local ms="$T/$1$2.ms" n; cat "$T/$1$2".* | awk '{print $3/1000}' | sort -n > "$ms"; n=$(wc -l < "$ms")
  at() { sed -n "$(( (n * $1 + 99) / 100 ))p" "$ms" | cut -d. -f1; }
  local lat="p50 $(at 50) ms, p95 $(at 95) ms, p99 $(at 99) ms"
  echo "$1, $2 at once: $(grep -oE 'tps = [0-9.]+' <<<"$out" | cut -c7-) per second, $lat, $(grep -oE 'failed transactions: [0-9]+' <<<"$out" || echo 'failed transactions: ?')"; }
T=$(mktemp -d); trap 'rm -rf "$T"' EXIT
echo "$M members, $(nproc) CPU cores shared with the load generator"
bench home 4; bench home 16; bench search 16; bench discover 16; bench drop 32
psql -qf race-setup.sql > /dev/null; bench race 32; psql -f race-verdict.sql

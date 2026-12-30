#!/usr/bin/env bash
# A complete VYBE back end on this machine for scripts/real-check.mjs: real Postgres 16 with pg_cron, the real Supabase Auth
# server and the real PostgREST, with every migration applied in order. It also proves a new environment (such as staging) can
# be made from this repository alone. Linux, run as root; everything lives in <dir> and nothing touches a real project.
#   bash scripts/real-stack.sh <dir>     then     DIR=<dir> node --experimental-strip-types scripts/real-check.mjs
set -euo pipefail
d="$(mkdir -p "${1:?usage: real-stack.sh <dir>}" && cd "$1" && pwd)"; root="$(cd "$(dirname "$0")/.." && pwd)"
AUTH="${AUTH_VERSION:-v2.201.0}"; REST="${REST_VERSION:-v16.8}"; bin=/usr/lib/postgresql/16/bin
[ -f /usr/share/postgresql/16/extension/pg_cron.control ] || { apt-get update -qq; apt-get install -y -qq postgresql-16 postgresql-16-cron >/dev/null; }
mkdir -p "$d/auth" "$d/rest"
[ -x "$d/auth/auth" ] || curl -fsSL "https://github.com/supabase/auth/releases/download/$AUTH/auth-$AUTH-x86.tar.gz" | tar xz -C "$d/auth"
[ -x "$d/rest/postgrest" ] || curl -fsSL "https://github.com/PostgREST/postgrest/releases/download/$REST/postgrest-$REST-linux-static-x86-64.tar.xz" | tar xJ -C "$d/rest"
id vybepg >/dev/null 2>&1 || useradd -m vybepg
pg=/tmp/vybe-real-pg
if [ -f "$pg/data/postmaster.pid" ]; then su vybepg -c "$bin/pg_ctl -D $pg/data stop -m immediate" >/dev/null || true; fi
rm -rf "$pg"; mkdir -p "$pg"; chown vybepg "$pg"
su vybepg -c "$bin/initdb -D $pg/data -U postgres -A trust >/dev/null"
printf "port = 5499\nunix_socket_directories = '%s'\nlisten_addresses = '127.0.0.1'\nmax_connections = 60\nshared_preload_libraries = 'pg_cron'\ncron.database_name = 'postgres'\n" "$pg" >> "$pg/data/postgresql.conf"
su vybepg -c "$bin/pg_ctl -D $pg/data -l $pg/log -w start" >/dev/null
P="psql -h $pg -p 5499 -U postgres -v ON_ERROR_STOP=1 -q"
$P <<'SQL'
create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls;
create role authenticator login noinherit; grant anon, authenticated, service_role to authenticator;
create role supabase_auth_admin login superuser; alter role supabase_auth_admin set search_path = auth;
create schema auth authorization supabase_auth_admin; create schema extensions; create schema storage; create extension pg_cron;
alter database postgres set search_path = public, extensions;
create table storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, owner uuid, metadata jsonb, created_at timestamptz default now());
create function storage.foldername(name text) returns text[] language sql immutable as $$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
alter table storage.objects enable row level security;
grant usage on schema auth, storage, public, extensions to anon, authenticated, service_role;
grant select, insert, delete on storage.objects to authenticated; grant all on all tables in schema storage to service_role;
alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
alter default privileges in schema public grant all on functions to anon, authenticated, service_role;
alter default privileges in schema public grant all on sequences to anon, authenticated, service_role;
SQL
DATABASE_URL="postgres://supabase_auth_admin@127.0.0.1:5499/postgres?sslmode=disable" GOTRUE_DB_DRIVER=postgres GOTRUE_DB_MIGRATIONS_PATH="$d/auth/migrations" GOTRUE_JWT_SECRET=local-test-secret-local-test-secret-1234 \
  GOTRUE_SITE_URL=http://localhost:4176 API_EXTERNAL_URL=http://127.0.0.1:8000/auth/v1 "$d/auth/auth" migrate >/dev/null 2>&1
n=0; for f in "$root"/supabase/migrations/*.sql; do $P -f "$f" >"$d/migration.log" 2>&1 || { echo "FAILED: $f"; grep -m3 ERROR "$d/migration.log"; exit 1; }; n=$((n + 1)); done
echo "$n migrations applied to a new database"

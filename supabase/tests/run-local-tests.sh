#!/usr/bin/env bash
# Runs the migrations + security tests on a throwaway local Postgres database.
# Usage: PGHOST=... PGPORT=... PGUSER=postgres supabase/tests/run-local-tests.sh
set -euo pipefail
cd "$(dirname "$0")/.."
DB="store_test_$$"
psql -q -d postgres -c "create database $DB" >/dev/null
trap 'psql -q -d postgres -c "drop database if exists $DB" >/dev/null' EXIT
psql -q -v ON_ERROR_STOP=1 -d "$DB" -f tests/supabase_mock.sql >/dev/null
for f in migrations/*.sql; do
  psql -q -v ON_ERROR_STOP=1 -d "$DB" -f "$f" >/dev/null
done
psql -q -tA -v ON_ERROR_STOP=1 -d "$DB" -f tests/store_core.test.sql 2>&1 | grep -v "^$" | sed 's/^psql:[^ ]* NOTICE:  /  /; s/^NOTICE:  /  /'

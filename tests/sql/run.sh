#!/usr/bin/env bash
# Applies the control-plane and tenant migrations to fresh databases on a
# PostgreSQL 15+ server and runs the SQL test suites (RLS isolation, state
# machine, ledgers, idempotency).
#
#   PG_TEST_URL=postgresql://postgres@localhost:54329/postgres tests/sql/run.sh
#
# The URL must be a superuser connection to a disposable server: the script
# drops and recreates the cafeos_*_test databases.
set -euo pipefail
shopt -s nullglob

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
ADMIN_URL="${PG_TEST_URL:-postgresql://postgres@localhost:54329/postgres}"
PSQL=(psql -X -q -v ON_ERROR_STOP=1 --no-psqlrc)

db_url() { echo "${ADMIN_URL%/*}/$1"; }

recreate() {
  "${PSQL[@]}" "$ADMIN_URL" -c "drop database if exists $1 with (force)" -c "create database $1"
}

apply_dir() {
  local url="$1" dir="$2"
  for f in "$dir"/*.sql; do
    echo "  migrate $(basename "$f")"
    "${PSQL[@]}" "$url" -f "$f" >/dev/null
  done
}

echo "== tenant data plane"
recreate cafeos_tenant_test
TENANT_URL="$(db_url cafeos_tenant_test)"
"${PSQL[@]}" "$TENANT_URL" -f "$ROOT/tests/sql/supabase-stub.sql" >/dev/null
apply_dir "$TENANT_URL" "$ROOT/supabase/tenant/migrations"
echo "  test tenant_suite.sql"
"${PSQL[@]}" "$TENANT_URL" -o /dev/null -f "$ROOT/tests/sql/tenant_suite.sql" 2>&1 | sed -E 's/^(psql:[^ ]+ )?WARNING:  /    /'

echo "== control plane"
recreate cafeos_control_test
CP_URL="$(db_url cafeos_control_test)"
"${PSQL[@]}" "$CP_URL" -f "$ROOT/tests/sql/supabase-stub.sql" >/dev/null
apply_dir "$CP_URL" "$ROOT/supabase/control-plane/migrations"
echo "  test control_plane_suite.sql"
"${PSQL[@]}" "$CP_URL" -o /dev/null -f "$ROOT/tests/sql/control_plane_suite.sql" 2>&1 | sed -E 's/^(psql:[^ ]+ )?WARNING:  /    /'

echo "ALL SQL TESTS PASSED"

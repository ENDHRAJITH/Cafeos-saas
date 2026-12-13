#!/usr/bin/env bash
# Restores a backup made by scripts/backup-shop.sh.
#
#   SHOP_DB_URL='postgresql://...' scripts/restore-shop.sh backups/shop-20270101T000000Z.sql.gz
#
# The target database must already have the CafeOS tables at the SAME version
# as the backup (new Supabase project: SHOP_MIGRATIONS_ONLY=1 npm run setup-shop).
# Everything in schemas public, app and private, and every login, is REPLACED
# by the backup, in one transaction: on any error nothing changes.
set -euo pipefail
: "${SHOP_DB_URL:?set SHOP_DB_URL to the Supabase Session pooler connection string}"
file="${1:?usage: restore-shop.sh <backup.sql.gz>}"

want="$(gzip -dc "$file" | sed -n '2s/^-- cafeos-migrations: //p')"
have="$(psql -X -q -At "$SHOP_DB_URL" -c "select string_agg(version, ',' order by version) from cafeos_meta.schema_migrations")"
if [[ "$want" != "$have" ]]; then
  echo "Version mismatch: the backup was taken at a different CafeOS migration version than this database." >&2
  echo "  backup:   ${want##*,}" >&2
  echo "  database: ${have##*,}" >&2
  exit 1
fi

if [[ "${SHOP_RESTORE_CONFIRM:-}" != "yes" ]]; then
  read -r -p "This replaces ALL shop data in the target database. Type yes to continue: " answer
  [[ "$answer" == "yes" ]] || { echo "Cancelled."; exit 1; }
fi

{
  echo "\\set ON_ERROR_STOP on"
  echo "begin;"
  # Rows are loaded as they were saved: skip triggers and foreign-key checks while loading.
  echo "set local session_replication_role = replica;"
  echo "set local client_min_messages = warning;"
  echo "do \$\$ begin
    execute (select 'truncate table ' || string_agg(format('%I.%I', schemaname, tablename), ', ') || ' cascade' from pg_tables
             where schemaname in ('public', 'app', 'private') or (schemaname = 'auth' and tablename in ('users', 'identities')));
  end \$\$;"
  gzip -dc "$file"
  echo "commit;"
} | psql -X -q -v ON_ERROR_STOP=1 "$SHOP_DB_URL" >/dev/null
echo "Restored $file"

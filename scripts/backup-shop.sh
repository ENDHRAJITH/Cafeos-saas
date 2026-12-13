#!/usr/bin/env bash
# Daily backup of one single-shop database (Supabase Free has no backups).
#
#   SHOP_DB_URL='postgresql://...' scripts/backup-shop.sh [output-dir]
#
# Writes <output-dir>/<db-name>-<UTC time>.sql.gz (default output-dir: ./backups,
# which git ignores). It holds the shop's data (schemas public, app, private) and
# its logins (auth.users, auth.identities), not the table definitions: restore
# with scripts/restore-shop.sh into a database migrated to the same CafeOS
# version. Uploaded images live in Supabase Storage or Cloudinary and are not
# included. The file contains customer data and password hashes: keep it private
# (the GitHub workflow encrypts it).
#
# Needs pg_dump of the same major version as the server (17 for Supabase today).
set -euo pipefail
: "${SHOP_DB_URL:?set SHOP_DB_URL to the Supabase Session pooler connection string}"
OUT_DIR="${1:-backups}"
mkdir -p "$OUT_DIR"
umask 077

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
name="${SHOP_BACKUP_NAME:-shop}"
file="$OUT_DIR/$name-$stamp.sql.gz"

versions="$(psql -X -q -At "$SHOP_DB_URL" -c "select string_agg(version, ',' order by version) from cafeos_meta.schema_migrations")"
{
  echo "-- CafeOS single-shop backup $stamp"
  echo "-- cafeos-migrations: $versions"
  pg_dump --data-only --no-owner --no-privileges --schema=public --schema=app --schema=private "$SHOP_DB_URL"
  pg_dump --data-only --no-owner --no-privileges --table=auth.users --table=auth.identities "$SHOP_DB_URL"
} | gzip -9 > "$file.partial"
mv "$file.partial" "$file"
echo "$file"

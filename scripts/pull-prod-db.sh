#!/usr/bin/env bash
# Copia el schema public de prod a Supabase local (los archivos de Storage NO se copian).
# Uso: PROD_DB_URL='postgresql://...:5432/postgres' scripts/pull-prod-db.sh   # DIRECT_URL de prod, sin pooler
set -euo pipefail
: "${PROD_DB_URL:?define PROD_DB_URL (DIRECT_URL de prod)}"
LOCAL_DB_URL="${LOCAL_DB_URL:-postgresql://postgres:postgres@supabase_db_backend:5432/postgres}"

# Este script borra el schema public del destino: solo se permite una base local.
case "$LOCAL_DB_URL" in
  *@supabase_db_backend:*) ;;
  *) echo "❌ LOCAL_DB_URL no es local: $LOCAL_DB_URL" >&2; exit 1 ;;
esac

docker run --rm --network supabase_network_backend postgres:17 sh -c '
  set -e
  psql "$2" -v ON_ERROR_STOP=1 -qc "drop schema if exists public cascade"
  pg_dump "$1" --schema=public --no-owner --no-privileges | psql "$2" -v ON_ERROR_STOP=1 -q
' _ "$PROD_DB_URL" "$LOCAL_DB_URL"
echo "✅ Prod copiada a $LOCAL_DB_URL"

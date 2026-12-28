#!/usr/bin/env bash
# Generic local rollback check (V2): schema before UP == schema after UP+DOWN, and UP re-applies to the
# same schema. Compares `pg_dump --schema-only` output, so every object (tables, functions, grants,
# policies, constraints) is covered.
# Usage: PIOS_PG_RUN="docker exec -i pios-pg17" scripts/db-rollback-check.sh <up.sql> <down.sql>
set -euo pipefail
cd "$(dirname "$0")/.."
UP=$1; DOWN=$2; DB=pios_rollback
read -r -a RUN <<<"${PIOS_PG_RUN:-sudo -u postgres}"
P=("${RUN[@]}" psql -U postgres -X -q -v ON_ERROR_STOP=1 -d "$DB")
dump() { "${RUN[@]}" pg_dump -U postgres --schema-only --no-owner -d "$DB" | grep -vE '^--|^$|^\\(un)?restrict' ; }
"${RUN[@]}" dropdb -U postgres --if-exists "$DB" >/dev/null 2>&1
"${RUN[@]}" createdb -U postgres "$DB"
"${P[@]}" -f - < supabase/tests/local/00_supabase_shim.sql >/dev/null
for f in supabase/migrations/*.sql; do [[ "$f" == "$UP" ]] && break; "${P[@]}" -f - < "$f" >/dev/null; done
before=$(dump | md5sum 2>/dev/null || dump | md5)
"${P[@]}" -1 -f - < "$UP" >/dev/null;   up=$(dump | md5sum 2>/dev/null || dump | md5)
"${P[@]}" -1 -f - < "$DOWN" >/dev/null; after=$(dump | md5sum 2>/dev/null || dump | md5)
"${P[@]}" -1 -f - < "$UP" >/dev/null;   again=$(dump | md5sum 2>/dev/null || dump | md5)
echo "before=${before%% *} up=${up%% *} after-down=${after%% *} re-up=${again%% *}"
"${RUN[@]}" dropdb -U postgres "$DB"
[[ "$before" == "$after" && "$up" == "$again" && "$before" != "$up" ]] && echo "ok   rollback restores the schema exactly; re-apply is identical" || { echo "FAIL"; exit 1; }

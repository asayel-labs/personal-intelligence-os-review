#!/usr/bin/env bash
# Local check of a migration's rollback: build the schema up to the migration, snapshot the objects
# it changes, apply it, apply the rollback, compare with the snapshot, then apply it again.
# Usage: scripts/db-rollback-test.sh   (local PostgreSQL superuser via `sudo -u postgres`)
set -euo pipefail
cd "$(dirname "$0")/.."
DB=pios_rollback
P=(sudo -u postgres psql -X -q -v ON_ERROR_STOP=1 -d "$DB")
UP=supabase/migrations/20261203092152_arabic_search.sql
DOWN=supabase/rollback/20261203092152_arabic_search.down.sql
sudo -u postgres dropdb --if-exists "$DB" >/dev/null
sudo -u postgres createdb "$DB"
"${P[@]}" -f supabase/tests/local/00_supabase_shim.sql >/dev/null
for f in supabase/migrations/*.sql; do [[ "$f" == "$UP" ]] && break; "${P[@]}" -f "$f" >/dev/null; done
SNAP="select md5(string_agg(x, '|' order by x)) from (
  select pg_get_functiondef('public.search_knowledge'::regproc) x
  union all select a.attrelid::regclass || '.' || a.attname || '=' || pg_get_expr(d.adbin, d.adrelid)
    from pg_attrdef d join pg_attribute a on a.attrelid = d.adrelid and a.attnum = d.adnum where a.attname = 'tsv'
  union all select indexdef from pg_indexes where indexname like '%\_tsv') s"
before=$("${P[@]}" -At -c "$SNAP")
"${P[@]}" -1 -f "$UP" >/dev/null
up=$("${P[@]}" -At -c "$SNAP")
"${P[@]}" -1 -f "$DOWN" >/dev/null
after=$("${P[@]}" -At -c "$SNAP")
"${P[@]}" -1 -f "$UP" >/dev/null
again=$("${P[@]}" -At -c "$SNAP")
echo "before=$before up=$up after-down=$after re-up=$again"
[[ "$before" == "$after" && "$up" == "$again" && "$before" != "$up" ]] && echo "ok   rollback restores the original exactly; re-apply is identical" || { echo "FAIL"; exit 1; }
sudo -u postgres dropdb "$DB"

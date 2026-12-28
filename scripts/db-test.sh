#!/usr/bin/env bash
# Local database verification on plain PostgreSQL 16 + pgvector + pgTAP.
# Applies the Supabase shim (local only), all migrations in order, then every test file.
# Usage: scripts/db-test.sh            (needs a local postgres superuser via `sudo -u postgres`)
#        PIOS_PG_RUN="docker exec -i pios-pg16" scripts/db-test.sh   (local container, e.g. pgvector/pgvector:pg16
#        with postgresql-16-pgtap installed). SQL files are streamed on stdin, so paths stay on the host.
set -euo pipefail
cd "$(dirname "$0")/.."
DB=${PIOS_TEST_DB:-pios_test}
read -r -a RUN <<<"${PIOS_PG_RUN:-sudo -u postgres}"
export PIOS_PG_RUN="${RUN[*]}"
PSQL=("${RUN[@]}" psql -U postgres -X -q -v ON_ERROR_STOP=1 -d "$DB")

"${RUN[@]}" dropdb -U postgres --if-exists "$DB" >/dev/null
"${RUN[@]}" createdb -U postgres "$DB"
"${RUN[@]}" psql -U postgres -X -q -d "$DB" -c "alter database $DB set timezone to 'UTC'" >/dev/null

"${PSQL[@]}" -f - < supabase/tests/local/00_supabase_shim.sql >/dev/null
for f in supabase/migrations/*.sql; do
  "${PSQL[@]}" -f - < "$f" >/dev/null || { echo "MIGRATION FAILED: $f"; exit 1; }
done
echo "migrations: $(ls supabase/migrations/*.sql | wc -l) applied"
"${PSQL[@]}" -c "create extension if not exists pgtap with schema extensions" >/dev/null
"${PSQL[@]}" -f - < supabase/tests/helpers.sql >/dev/null

fail=0
for t in supabase/tests/database/*.test.sql; do
  out=$("${PSQL[@]}" -At -f - < "$t" 2>&1) || true
  total=$(grep -cE '^(ok|not ok) ' <<<"$out" || true)
  bad=$(grep -cE '^not ok ' <<<"$out" || true)
  if [[ $bad -gt 0 || $total -eq 0 ]] || grep -qE 'ERROR|Looks like' <<<"$out"; then
    fail=1; echo "FAIL $t ($((total-bad))/$total)"; grep -E '^not ok|^#|ERROR' <<<"$out" | head -40
  else
    echo "ok   $t ($total/$total)"
  fi
done
for s in supabase/tests/concurrency/*.sh; do
  [[ -f "$s" ]] || continue
  if PIOS_TEST_DB="$DB" bash "$s"; then echo "ok   $s"; else fail=1; echo "FAIL $s"; fi
done
exit $fail

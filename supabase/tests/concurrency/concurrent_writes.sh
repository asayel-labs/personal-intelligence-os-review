#!/usr/bin/env bash
# Concurrency verification with real parallel sessions (committed data, real clock).
#  A. Two writers with the same expected version → exactly one succeeds, the other gets 40001.
#  B. Two writers without a version token → both apply in order; bitemporal invariant holds.
#  C. Two simultaneous approvals of one proposal → same result, knowledge created exactly once.
#  D. Connected accounts: one reading and one token refresh at a time.
set -uo pipefail
DB=${PIOS_TEST_DB:-pios_test}
read -r -a RUN <<<"${PIOS_PG_RUN:-sudo -u postgres}"
UID_C=$("${RUN[@]}" psql -U postgres -X -At -d "$DB" -c "select md5('pios-conc')::uuid")
CLAIMS="{\"sub\":\"$UID_C\",\"role\":\"authenticated\"}"
q() { "${RUN[@]}" psql -U postgres -X -At -q -v ON_ERROR_STOP=1 -d "$DB" "$@"; }
as_user() { # $1 = SQL run as the user inside one transaction, holding locks for 1s before commit
  q -c "begin; select set_config('request.jwt.claims', '$CLAIMS', true); set local role authenticated; $1; select pg_sleep(1); commit;" 2>&1
}
TMP=$(mktemp -d); trap 'rm -rf "$TMP"' EXIT # own files, so suites can run side by side
fail=0
check() { if [[ "$2" == "$3" ]]; then echo "  ok   - $1"; else echo "  FAIL - $1 (got '$2', want '$3')"; fail=1; fi; }

q -c "delete from private.clock; delete from auth.users where id = '$UID_C'; insert into auth.users (id, email) values ('$UID_C', 'conc@example.test');" >/dev/null
MEM=$(q -c "begin; select set_config('request.jwt.claims', '$CLAIMS', true); set local role authenticated;
            select memory_id from public.create_memory('project', 'Stack', 'Firebase', '2026-01-01'); commit;" | grep -E '^[0-9a-f-]{36}$')

# A — optimistic concurrency token
as_user "select public.record_change('$MEM', 'update', 'Stack', 'Supabase A', '2026-06-01', null, 'A', p_expected_version => 1)" > "$TMP/a1" &
as_user "select public.record_change('$MEM', 'update', 'Stack', 'Supabase B', '2026-06-01', null, 'B', p_expected_version => 1)" > "$TMP/a2" &
wait
ok=$(grep -L "ERROR" "$TMP/a1" "$TMP/a2" | wc -l | tr -d " ")
stale=$(grep -l "stale write" "$TMP/a1" "$TMP/a2" | wc -l | tr -d " ")
check "A: same expected version → exactly one writer succeeds" "$ok" "1"
check "A: the other is rejected as stale (40001)" "$stale" "1"
check "A: history has create + carry + one update" "$(q -c "select count(*) from public.memory_versions where memory_id = '$MEM'")" "3"

# B — no token: serialized by the row lock, both applied, invariant intact
as_user "select public.record_change('$MEM', 'update', 'Stack', 'Change C', '2026-09-01', null, 'C')" > "$TMP/b1" &
as_user "select public.record_change('$MEM', 'update', 'Stack', 'Change D', '2026-10-01', null, 'D')" > "$TMP/b2" &
wait
check "B: both unguarded writers succeed (serialized)" "$(grep -c ERROR "$TMP/b1" "$TMP/b2" | awk -F: '{s+=$2} END {print s}')" "0"
check "B: no two versions overlap in valid × system time" "$(q -c "
  select count(*) from public.memory_versions a join public.memory_versions b
    on a.memory_id = b.memory_id and a.id < b.id
   and a.valid_period && b.valid_period and a.sys_period && b.sys_period
  where a.memory_id = '$MEM'")" "0"
check "B: exactly one current version at any valid instant" "$(q -c "
  select max(n) from (select d, count(*) n from generate_series('2026-01-01'::timestamptz, '2026-12-31', '1 day') d
    join public.memory_versions v on v.memory_id = '$MEM' and v.sys_to is null and v.valid_period @> d group by d) x")" "1"
check "B: version numbers are gap-free" "$(q -c "select max(version_no) = count(*) from public.memory_versions where memory_id = '$MEM'")" "t"

# C — duplicate approvals
PROP=$(q -c "begin; select set_config('request.jwt.claims', '$CLAIMS', true); set local role authenticated;
  insert into public.proposals (type, payload, origin) values ('memory', '{\"kind\":\"idea\",\"title\":\"Once\",\"content\":\"Only once\"}', 'dream') returning id; commit;" | grep -E '^[0-9a-f-]{36}$')
as_user "select public.approve_proposal('$PROP')" > "$TMP/c1" &
as_user "select public.approve_proposal('$PROP')" > "$TMP/c2" &
wait
check "C: both approval calls succeed" "$(grep -c ERROR "$TMP/c1" "$TMP/c2" | awk -F: '{s+=$2} END {print s}')" "0"
check "C: both return the same applied result" "$(grep -h memory_id "$TMP/c1" "$TMP/c2" | sort -u | wc -l | tr -d " ")" "1"
check "C: knowledge created exactly once" "$(q -c "select count(*) from public.memory_versions where proposal_id = '$PROP'")" "1"

# D — connected accounts: one reader at a time, one refresh of a single-use token
CON=$(q -c "select gen_random_uuid()")
as_user "select public.save_connection('$CON', 'github', '1', 'conc', '{}', repeat('c', 40), 'v1')" > "$TMP/d0"
as_user "select public.claim_sync('$CON', 'manual')" > "$TMP/d1" &
as_user "select public.claim_sync('$CON', 'auto')" > "$TMP/d2" &
as_user "select 'won=' || public.claim_secret_refresh('$CON', 1)" > "$TMP/d3" &
as_user "select 'won=' || public.claim_secret_refresh('$CON', 1)" > "$TMP/d4" &
wait
check "D: two readings at once → one runs" "$(q -c "select count(*) from public.sync_runs where connection_id = '$CON'")" "1"
check "D: the other is refused" "$(grep -l ERROR "$TMP/d1" "$TMP/d2" | wc -l | tr -d " ")" "1"
check "D: two refreshes at once → one wins" "$(cat "$TMP/d3" "$TMP/d4" | grep -c 'won=true')" "1"

# E — outside access: one use of a code, and no access left after two uses at once
H() { printf '%s' "$1" | shasum -a 256 | cut -c1-64; }
as_user "select public.mcp_consent('https://claude.ai/oauth/x', 'x', 'claude.ai', 'http://localhost/callback', repeat('c', 43), 'r', array['knowledge:read'], '$(H code)')" > "$TMP/e0"
EX() { q -c "select public.mcp_exchange('$(H code)', 'https://claude.ai/oauth/x', 'http://localhost/callback', repeat('c', 43), 'r', '$(H "a$1")', '$(H "r$1")') ->> 'ok'"; }
EX 1 > "$TMP/e1" & EX 2 > "$TMP/e2" &
wait
check "E: one code, two exchanges at once → one succeeds" "$(cat "$TMP/e1" "$TMP/e2" | grep -c true)" "1"
check "E: and the copied code leaves no live access" "$(q -c "select count(*) from public.mcp_grants where user_id = '$UID_C' and revoked_at is null")" "0"

q -c "delete from auth.users where id = '$UID_C'" >/dev/null
exit $fail

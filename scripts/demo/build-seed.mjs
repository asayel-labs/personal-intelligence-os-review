#!/usr/bin/env node
// Demo seed generator. Plain Node ESM, no dependencies.
//
//   node scripts/demo/build-seed.mjs          → (re)writes supabase/migrations/20261201120100_demo_seed.sql
//   node scripts/demo/build-seed.mjs --check  → exits 1 if the committed migration is not what the fixture produces
//   (npm run demo:build / npm run demo:check runs this plus the fixture privacy check)
//
// Reads seed/demo/noura.json and emits a migration defining private.seed_demo(uuid) and
// public.reset_demo(). The seed replays the fixture's events in order: for each event it freezes
// private.clock at the event's `at` (system time) and calls the same public RPCs / inserts a real
// user's session would, so every guard trigger and invariant applies. Output is deterministic:
// the same fixture always produces byte-identical SQL.
import { readFileSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const FIXTURE = "seed/demo/noura.json";
const SEED_START = "2026-06-01T00:00:00Z";
const SEED_END = "2026-12-01T00:00:00Z"; // every event must be recorded before this instant

const ENUMS = {
  memory_kind: ["person", "project", "skill", "goal", "decision", "idea", "document", "fact", "belief", "plan", "memory"],
  epistemic_status: ["fact", "belief", "plan", "decision", "assumption", "question"],
  change: ["update", "correct", "retract"],
  relation_type: ["relates_to", "supports", "contradicts", "depends_on", "part_of", "involves", "requires_skill",
    "advances_goal", "decided_by", "derived_from", "inspired_by", "supersedes"],
  link_classification: ["user", "extracted", "inferred"],
  origin: ["onboarding", "inbox", "dream", "serendipity", "council", "assistant"],
  proposal_type: ["memory", "version", "retraction", "link", "decision"],
  conflict_relation: ["contradicts", "duplicates", "refines"],
  conflict_status: ["resolved", "dismissed"],
  detected_by: ["on_write", "dream", "user"],
  advisor: ["system", "strategic", "technical", "critical", "creative", "chair"],
  mime: ["text/plain", "text/markdown"],
};

class FixtureError extends Error {}
const fail = (where, msg) => { throw new FixtureError(`${where}: ${msg}`); };

// ── SQL literal helpers ─────────────────────────────────────────────────────
const lit = (s) => (s === null || s === undefined ? "null" : `'${String(s).replace(/'/g, "''")}'`);
const normTime = (where, s) => {
  if (typeof s !== "string") fail(where, `expected a timestamp string, got ${JSON.stringify(s)}`);
  const iso = /^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T00:00:00Z` : s;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(iso) || Number.isNaN(Date.parse(iso))) {
    fail(where, `timestamps must be YYYY-MM-DD or YYYY-MM-DDTHH:MM:SSZ (UTC), got ${s}`);
  }
  return iso;
};
const ts = (where, s) => (s === null || s === undefined ? "null" : `${lit(normTime(where, s))}::timestamptz`);
const oneOf = (where, field, v, list) => { if (!list.includes(v)) fail(where, `${field} must be one of ${list.join(", ")} (got ${v})`); return v; };
const text = (where, field, v, max) => {
  if (typeof v !== "string" || v.trim() === "") fail(where, `${field} is required`);
  if ([...v].length > max) fail(where, `${field} exceeds ${max} characters`);
  if (v.includes("$seed$")) fail(where, `${field} contains the reserved token $seed$`);
  return v;
};

// ── State: every key, what it names, and the text it carries (for quote checks) ──
const ids = new Map(); // "m:key" | "v:key" | "c:key" | "l:key" | "s:key" | "x:key" | "b:key" | "p:key" | "k:key" → info
const ordinal = new Map(); // memory key → number of recorded changes
const define = (where, ns, key, info = {}) => {
  if (typeof key !== "string" || !/^[a-z0-9][a-z0-9.#-]*$/.test(key)) fail(where, `invalid key ${JSON.stringify(key)}`);
  if (ids.has(`${ns}:${key}`)) fail(where, `duplicate key ${ns}:${key}`);
  ids.set(`${ns}:${key}`, info);
};
const need = (where, ns, key) => {
  if (!ids.has(`${ns}:${key}`)) fail(where, `unknown ${ns}:${key} (keys must be defined by an earlier op)`);
  return ids.get(`${ns}:${key}`);
};
const ref = (where, ns, key) => { need(where, ns, key); return `(ids ->> ${lit(`${ns}:${key}`)})::uuid`; };
const optRef = (where, ns, key) => (key === undefined || key === null ? "null" : ref(where, ns, key));
const setIds = (pairs) => `  ids := ids || jsonb_build_object(${pairs.map(([k, e]) => `${lit(k)}, ${e}`).join(", ")});`;

// "@m:key" style references inside JSON payloads / council content.
const REF = /^@([mvclsp]):(.+)$/;
const hasRef = (v) => (typeof v === "string" ? REF.test(v) : v && typeof v === "object" ? Object.values(v).some(hasRef) : false);
const jsonExpr = (where, v) => {
  if (!hasRef(v)) return `${lit(JSON.stringify(v))}::jsonb`;
  if (typeof v === "string") { const [, ns, key] = v.match(REF); need(where, ns, key); return `(ids ->> ${lit(`${ns}:${key}`)})`; }
  if (Array.isArray(v)) return `jsonb_build_array(${v.map((x) => jsonExpr(where, x)).join(", ")})`;
  return `jsonb_build_object(${Object.entries(v).map(([k, x]) => `${lit(k)}, ${jsonExpr(where, x)}`).join(", ")})`;
};
// Every {type, id, quote} citation must quote its cited record verbatim.
const checkCitations = (where, v) => {
  if (!v || typeof v !== "object") return;
  if (Array.isArray(v)) { v.forEach((x) => checkCitations(where, x)); return; }
  if (typeof v.quote === "string" && typeof v.id === "string" && REF.test(v.id)) {
    const [, ns, key] = v.id.match(REF);
    const t = need(where, ns, key).text;
    if (typeof t !== "string" || !t.includes(v.quote)) fail(where, `citation quote is not verbatim in ${ns}:${key}: ${v.quote}`);
  }
  Object.values(v).forEach((x) => checkCitations(where, x));
};

const versionKey = (memKey) => {
  const n = (ordinal.get(memKey) ?? 0) + 1;
  ordinal.set(memKey, n);
  return `${memKey}.v${n}`;
};

// ── Evidence (verbatim quote check happens here, at generation time, too) ─────
function evidenceSql(where, subjectCol, subjectExpr, list = []) {
  return list.map((e, i) => {
    const w = `${where} evidence[${i}]`;
    const quote = text(w, "quote", e.quote, 2000);
    let citedCol, citedExpr, citedText;
    if (e.chunk !== undefined) { citedCol = "cited_chunk_id"; citedExpr = ref(w, "c", e.chunk); citedText = need(w, "c", e.chunk).text; }
    else if (e.version !== undefined) { citedCol = "cited_version_id"; citedExpr = ref(w, "v", e.version); citedText = need(w, "v", e.version).text; }
    else fail(w, "evidence needs `chunk` or `version`");
    if (!citedText || !citedText.includes(quote)) fail(w, `quote is not verbatim in the cited text: ${quote}`);
    return `  insert into public.evidence (user_id, ${subjectCol}, ${citedCol}, quote) values (p_user, ${subjectExpr}, ${citedExpr}, ${lit(quote)});`;
  });
}

// ── Ops ─────────────────────────────────────────────────────────────────────
const stats = { memories: 0, changes: { update: 0, correct: 0, retract: 0 }, links: 0, conflicts: 0, contradictions: 0,
  sources: 0, chunks: 0, evidence: 0, proposals: 0, council_turns: 0 };

const OPS = {
  source(w, op) {
    define(w, "s", op.key);
    const title = text(w, "title", op.title, 300);
    oneOf(w, "kind", op.kind, ["note"]);
    oneOf(w, "mime", op.mime, ENUMS.mime);
    if (!Array.isArray(op.chunks) || op.chunks.length === 0) fail(w, "chunks must be a non-empty array");
    const full = op.chunks.join("\n\n");
    const sha = createHash("sha256").update(full, "utf8").digest("hex");
    const out = [
      `  insert into public.sources (user_id, kind, title, mime, sha256, byte_size) values (p_user, 'note'::public.source_kind, ${lit(title)}, ${lit(op.mime)}, ${lit(sha)}, ${Buffer.byteLength(full, "utf8")}) returning id into v_id;`,
      setIds([[`s:${op.key}`, "v_id"]]),
    ];
    let pos = 0;
    op.chunks.forEach((c, i) => {
      const content = text(`${w} chunk ${i}`, "chunk", c, 20000);
      const len = [...content].length;
      define(w, "c", `${op.key}#${i}`, { text: content });
      out.push(`  insert into public.source_chunks (user_id, source_id, idx, content, char_start, char_end) values (p_user, ${ref(w, "s", op.key)}, ${i}, ${lit(content)}, ${pos}, ${pos + len}) returning id into v_id;`);
      out.push(setIds([[`c:${op.key}#${i}`, "v_id"]]));
      pos += len + 2; // the "\n\n" separator
      stats.chunks++;
    });
    stats.sources++;
    return out;
  },

  memory(w, op) {
    define(w, "m", op.key, { kind: oneOf(w, "kind", op.kind, ENUMS.memory_kind) });
    const title = text(w, "title", op.title, 300), content = text(w, "content", op.content, 20000);
    const vk = versionKey(op.key);
    define(w, "v", vk, { text: content, memory: op.key });
    stats.memories++;
    stats.evidence += (op.evidence ?? []).length;
    return [
      `  select * into r from public.create_memory(p_kind => ${lit(op.kind)}::public.memory_kind, p_title => ${lit(title)}, p_content => ${lit(content)},`,
      `    p_valid_from => ${ts(w, op.valid_from)}, p_valid_to => ${ts(w, op.valid_to)}, p_epistemic => ${lit(oneOf(w, "epistemic", op.epistemic ?? "fact", ENUMS.epistemic_status))}::public.epistemic_status,`,
      `    p_reason => ${lit(op.reason)}, p_source_id => ${optRef(w, "s", op.source)});`,
      setIds([[`m:${op.key}`, "r.memory_id"], [`v:${vk}`, "r.version_id"]]),
      ...evidenceSql(w, "subject_version_id", ref(w, "v", vk), op.evidence),
    ];
  },

  change(w, op) {
    const type = oneOf(w, "type", op.type, ENUMS.change);
    const retract = type === "retract";
    const memRef = ref(w, "m", op.memory);
    if (retract && (op.title || op.content)) fail(w, "a retraction carries no title/content");
    const title = retract ? null : text(w, "title", op.title, 300);
    const content = retract ? null : text(w, "content", op.content, 20000);
    text(w, "reason", op.reason, 1000);
    const vk = versionKey(op.memory);
    define(w, "v", vk, { text: content, memory: op.memory });
    if (retract && op.evidence?.length) fail(w, "evidence on a retraction tombstone is not supported");
    stats.changes[type]++;
    stats.evidence += (op.evidence ?? []).length;
    return [
      `  v_id := public.record_change(p_memory_id => ${memRef}, p_change_type => ${lit(type)}::public.change_type, p_title => ${lit(title)}, p_content => ${lit(content)},`,
      `    p_valid_from => ${ts(w, op.valid_from)}, p_valid_to => ${ts(w, op.valid_to)}, p_reason => ${lit(op.reason)}, p_source_id => ${optRef(w, "s", op.source)},`,
      `    p_epistemic => ${op.epistemic ? `${lit(oneOf(w, "epistemic", op.epistemic, ENUMS.epistemic_status))}::public.epistemic_status` : "null"});`,
      setIds([[`v:${vk}`, "v_id"]]),
      ...evidenceSql(w, "subject_version_id", ref(w, "v", vk), op.evidence),
    ];
  },

  link(w, op) {
    const from = ref(w, "m", op.from), to = ref(w, "m", op.to);
    if (op.from === op.to) fail(w, "a link needs two different memories");
    define(w, "l", op.key, {});
    stats.links++;
    stats.evidence += (op.evidence ?? []).length;
    return [
      `  v_id := public.create_link(p_from => ${from}, p_to => ${to}, p_relation => ${lit(oneOf(w, "relation", op.relation, ENUMS.relation_type))}::public.relation_type,`,
      `    p_reason => ${lit(text(w, "reason", op.reason, 1000))}, p_classification => ${lit(oneOf(w, "classification", op.classification ?? "user", ENUMS.link_classification))}::public.link_classification,`,
      `    p_valid_from => ${ts(w, op.valid_from)}, p_valid_to => ${ts(w, op.valid_to)});`,
      setIds([[`l:${op.key}`, "v_id"]]),
      ...evidenceSql(w, "subject_link_id", ref(w, "l", op.key), op.evidence),
    ];
  },

  end_link(w, op) {
    // The link key moves to the successor row (the closed row keeps its own id and evidence).
    return [`  v_id := public.end_link(${ref(w, "l", op.link)}, ${ts(w, op.valid_to)});`, setIds([[`l:${op.link}`, "v_id"]])];
  },

  retract_link(w, op) {
    return [`  perform public.retract_link(${ref(w, "l", op.link)});`];
  },

  conflict(w, op) {
    const a = ref(w, "v", op.a), b = ref(w, "v", op.b);
    define(w, "x", op.key);
    const rel = oneOf(w, "relation", op.relation, ENUMS.conflict_relation);
    stats.conflicts++;
    if (rel === "contradicts") stats.contradictions++;
    return [
      `  v_id := public.flag_conflict(${a}, ${b}, ${lit(rel)}::public.conflict_relation, ${lit(text(w, "explanation", op.explanation, 2000))}, ${lit(oneOf(w, "detected_by", op.detected_by, ENUMS.detected_by))});`,
      setIds([[`x:${op.key}`, "v_id"]]),
    ];
  },

  resolve(w, op) {
    return [`  perform public.resolve_conflict(${ref(w, "x", op.conflict)}, ${lit(oneOf(w, "status", op.status, ENUMS.conflict_status))}::public.conflict_status, ${lit(text(w, "resolution", op.resolution, 1000))});`];
  },

  batch(w, op) {
    define(w, "b", op.key);
    const origin = oneOf(w, "origin", op.origin, ENUMS.origin);
    const out = [
      `  insert into public.review_batches (user_id, origin, source_id, title) values (p_user, ${lit(origin)}::public.knowledge_origin, ${optRef(w, "s", op.source)}, ${lit(text(w, "title", op.title, 300))}) returning id into v_id;`,
      setIds([[`b:${op.key}`, "v_id"]]),
    ];
    if (!Array.isArray(op.proposals) || op.proposals.length === 0) fail(w, "a batch needs proposals");
    for (const p of op.proposals) {
      const pw = `${w} proposal ${p.key}`;
      const type = oneOf(pw, "type", p.type, ENUMS.proposal_type);
      if (!p.payload || typeof p.payload !== "object" || Array.isArray(p.payload)) fail(pw, "payload must be an object");
      define(pw, "p", p.key, { type, payload: p.payload });
      stats.proposals++;
      stats.evidence += (p.evidence ?? []).length;
      out.push(
        `  insert into public.proposals (user_id, batch_id, type, payload, rationale, origin, source_id) values (p_user, ${ref(pw, "b", op.key)}, ${lit(type)}::public.proposal_type,`,
        `    ${jsonExpr(pw, p.payload)}, ${lit(p.rationale)}, ${lit(origin)}::public.knowledge_origin, ${optRef(pw, "s", op.source)}) returning id into v_id;`,
        setIds([[`p:${p.key}`, "v_id"]]),
        ...evidenceSql(pw, "subject_proposal_id", ref(pw, "p", p.key), p.evidence),
      );
    }
    return out;
  },

  approve(w, op) {
    const p = need(w, "p", op.proposal);
    const payload = op.edited_payload ?? p.payload;
    const out = [`  v_applied := public.approve_proposal(${ref(w, "p", op.proposal)}, ${op.edited_payload ? jsonExpr(w, op.edited_payload) : "null"});`];
    if (p.type === "memory" || p.type === "decision") {
      if (!op.as) fail(w, "approving a memory/decision proposal needs `as` (the new memory's key)");
      define(w, "m", op.as, { kind: payload.kind ?? "decision" });
      const vk = versionKey(op.as);
      define(w, "v", vk, { text: payload.content, memory: op.as });
      stats.memories++;
      out.push(setIds([[`m:${op.as}`, "v_applied ->> 'memory_id'"], [`v:${vk}`, "v_applied ->> 'version_id'"]]));
    } else if (p.type === "version" || p.type === "retraction") {
      const m = String(payload.memory_id ?? "").match(/^@m:(.+)$/);
      if (!m) fail(w, "version proposals must reference their memory as @m:<key>");
      const vk = versionKey(m[1]);
      define(w, "v", vk, { text: payload.content ?? null, memory: m[1] });
      stats.changes[p.type === "retraction" ? "retract" : payload.change_type ?? "update"]++;
      out.push(setIds([[`v:${vk}`, "v_applied ->> 'version_id'"]]));
    } else if (p.type === "link") {
      if (!op.as) fail(w, "approving a link proposal needs `as` (the new link's key)");
      define(w, "l", op.as, {});
      stats.links++;
      out.push(setIds([[`l:${op.as}`, "v_applied ->> 'link_id'"]]));
    }
    return out;
  },

  reject(w, op) {
    return [`  perform public.reject_proposal(${ref(w, "p", op.proposal)});`];
  },

  council(w, op) {
    define(w, "k", op.key);
    const turns = op.turns ?? [];
    if (turns.length < 1 || turns.length > 10) fail(w, "a council session has 1..10 turns");
    const snapshot = (op.evidence_snapshot ?? []).map((vk) => ({ type: "version", id: `@v:${vk}` }));
    const out = [
      `  insert into public.council_sessions (user_id, question, frame, evidence_snapshot, token_budget) values (p_user, ${lit(text(w, "question", op.question, 2000))}, ${lit(op.frame)},`,
      `    ${jsonExpr(w, snapshot)}, ${Number.isInteger(op.token_budget) ? op.token_budget : 60000}) returning id into v_id;`,
      setIds([[`k:${op.key}`, "v_id"]]),
      `  update public.council_sessions set status = 'running' where id = ${ref(w, "k", op.key)};`,
    ];
    turns.forEach((t, i) => {
      const tw = `${w} turn ${i}`;
      if (!Number.isInteger(t.step) || t.step < 1 || t.step > 6) fail(tw, "step must be 1..6");
      oneOf(tw, "advisor", t.advisor, ENUMS.advisor);
      checkCitations(tw, t.content);
      stats.council_turns++;
      // Token counts stay 0: these turns were written by hand, no model call happened.
      out.push(`  insert into public.council_turns (user_id, session_id, step, advisor, content) values (p_user, ${ref(tw, "k", op.key)}, ${t.step}, ${lit(t.advisor)}::public.advisor,`);
      out.push(`    ${jsonExpr(tw, t.content)});`);
    });
    out.push(`  update public.council_sessions set status = ${lit(oneOf(w, "status", op.status, ["running", "awaiting_decision"]))} where id = ${ref(w, "k", op.key)};`);
    return out;
  },

  council_decide(w, op) {
    return [
      `  update public.council_sessions set status = 'decided', decision_memory_id = ${ref(w, "m", op.decision_memory)}, decided_at = private.now()`,
      `    where id = ${ref(w, "k", op.council)} and user_id = p_user;`,
    ];
  },
};

// ── Build ───────────────────────────────────────────────────────────────────
function build(fixture) {
  const head = [];
  const events = [];
  const p = fixture.profile ?? {};
  head.push(`  update public.profiles set display_name = ${lit(text("profile", "display_name", p.display_name, 120))}, locale = ${lit(oneOf("profile", "locale", p.locale, ["ar", "en"]))} where user_id = p_user;`);
  let prev = SEED_START;
  (fixture.events ?? []).forEach((ev, i) => {
    const at = normTime(`events[${i}]`, ev.at);
    if (!(at > prev) && !(i === 0 && at >= prev)) fail(`events[${i}]`, `event times must be strictly increasing and within the seed window (got ${at} after ${prev})`);
    if (at >= SEED_END) fail(`events[${i}]`, `event at ${at} is not before ${SEED_END}`);
    prev = at;
    const body = [];
    events.push(body);
    body.push("", `  -- ── ${at}${ev.note ? ` · ${ev.note.replace(/\n/g, " ")}` : ""}`);
    body.push(`  insert into private.clock (singleton, frozen_at) values (true, ${lit(at)}::timestamptz) on conflict (singleton) do update set frozen_at = excluded.frozen_at;`);
    (ev.ops ?? []).forEach((op, j) => {
      const w = `events[${i}] ${at} ops[${j}] ${op.op}`;
      if (!OPS[op.op]) fail(w, "unknown op");
      body.push(...OPS[op.op](w, op));
    });
  });

  // Documentation sections must reference real keys.
  for (const c of fixture.time_travel_cases ?? []) need("time_travel_cases", "m", c.memory);
  for (const q of fixture.questions?.answerable ?? []) for (const e of q.evidence ?? []) {
    const m = String(e).match(REF);
    if (!m) fail("questions", `bad evidence ref ${e}`);
    need("questions", m[1], m[2]);
  }
  return { head, events };
}

// Each part is applied as its own migration (the remote connector takes one statement batch per
// call; one ~100 KB function was too large to transport safely). Parts are SECURITY INVOKER, pinned
// search_path, EXECUTE revoked from every client role: only private.seed_demo (owner) calls them.
const PART_BYTES = 16_000;
function split(events) {
  const parts = [];
  let cur = [];
  let size = 0;
  for (const ev of events) {
    const n = Buffer.byteLength(ev.join("\n"), "utf8");
    if (cur.length && size + n > PART_BYTES) {
      parts.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(ev);
    size += n;
  }
  if (cur.length) parts.push(cur);
  return parts;
}

function renderPart(i, total, events, fixtureSha) {
  return `-- 1200 · Demo seed part ${i}/${total} — GENERATED by scripts/demo/build-seed.mjs from ${FIXTURE}; do not edit.
-- Fixture sha256: ${fixtureSha}
-- Replays a slice of the synthetic fixture for private.seed_demo (see the demo_seed migration for the
-- safety contract: demo accounts only, clock restored, claims restored, all guards apply).
create function private.seed_demo_part_${i}(p_user uuid, ids jsonb) returns jsonb
language plpgsql security invoker set search_path = '' as $seed$
declare
  r record;
  v_id uuid;
  v_applied jsonb;
begin
  if p_user is null or not coalesce((select p.is_demo from public.profiles p where p.user_id = p_user), false) then
    raise exception 'demo seed refused: the target profile is not a demo account' using errcode = '42501';
  end if;
${events.map((e) => e.join("\n")).join("\n")}

  return ids;
end $seed$;

revoke all on function private.seed_demo_part_${i}(uuid, jsonb) from public, anon, authenticated, service_role;
`;
}

function render(fixtureText) {
  const fixture = JSON.parse(fixtureText);
  const { head, events } = build(fixture);
  const fixtureSha = createHash("sha256").update(fixtureText, "utf8").digest("hex");
  const parts = split(events);
  const calls = parts.map((_, i) => `  ids := private.seed_demo_part_${i + 1}(p_user, ids);`);
  const files = parts.map((evs, i) => ({ name: `demo_seed_part${i + 1}`, sql: renderPart(i + 1, parts.length, evs, fixtureSha) }));
  const body = [...head, "", "  -- Replay the fixture, part by part (each part is its own migration).", ...calls];
  // The core (seed_demo + reset_demo) is "create or replace": the first applied version lives in
  // the historical demo_seed migration; demo_seed_core carries the current definition.
  files.push({ name: "demo_seed_core", sql: renderMain(body, fixtureSha) });
  return files;
}

function renderMain(body, fixtureSha) {
  return `-- 1200 · Demo Mode: synthetic seed for an isolated demo account + reset.
-- GENERATED by scripts/demo/build-seed.mjs from ${FIXTURE} — do not edit by hand.
-- Regenerate: npm run demo:build   ·   Verify up to date: npm run demo:check
-- Fixture sha256: ${fixtureSha}
--
-- Synthetic persona "Noura" only: every person, organization and event is fictional (no real data).
-- private.seed_demo(user) replays the fixture's events in order. For each event it freezes
-- private.clock at the event's system time and acts as that user (request.jwt.claims), calling the
-- same public RPCs / inserts a real session would — so every guard trigger, constraint and audit
-- trigger applies and history is backdated only through the database clock. It refuses any
-- account whose profile is not is_demo, and any account that already holds data.
-- Clock safety: the previous clock state (normally: none) and the caller's JWT claims are restored
-- before returning. private.clock changes are transactional, so other sessions never observe the
-- frozen clock; a failure rolls everything back, clock included.

-- SECURITY DEFINER — justification: the seed must (1) write private.clock, which only its owner may
-- write, and (2) run the user-facing RPCs on behalf of the demo user from a server-side reset. It
-- takes a single uuid, acts only on rows owned by that uuid (explicit user_id = p_user and same-owner
-- composite FKs), refuses non-demo profiles and non-empty accounts, and is not executable by any
-- client role (EXECUTE revoked below; only public.reset_demo calls it).
create or replace function private.seed_demo(p_user uuid) returns jsonb
language plpgsql security definer set search_path = '' as $seed$
declare
  ids jsonb := '{}'::jsonb;
  r record;
  v_id uuid;
  v_applied jsonb;
  v_prev_clock timestamptz;
  v_prev_claims text := current_setting('request.jwt.claims', true);
  v_prev_sub text := current_setting('request.jwt.claim.sub', true);
  v_counts jsonb;
begin
  if p_user is null then
    raise exception 'seed_demo needs a user id' using errcode = '22023';
  end if;
  if not coalesce((select p.is_demo from public.profiles p where p.user_id = p_user), false) then
    raise exception 'demo seed refused: the target profile is not a demo account' using errcode = '42501';
  end if;
  -- One seeding at a time (the clock is a singleton).
  perform pg_advisory_xact_lock(hashtext('pios.seed_demo'));
  if exists (select 1 from public.memories m where m.user_id = p_user)
     or exists (select 1 from public.sources s where s.user_id = p_user)
     or exists (select 1 from public.review_batches b where b.user_id = p_user)
     or exists (select 1 from public.proposals x where x.user_id = p_user)
     or exists (select 1 from public.council_sessions c where c.user_id = p_user) then
    raise exception 'demo account is not empty; use public.reset_demo()' using errcode = '55000';
  end if;

  select c.frozen_at into v_prev_clock from private.clock c;
  perform set_config('request.jwt.claim.sub', '', true);
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);

${body.join("\n")}

  -- ── Restore the clock and the caller's identity ──
  -- WHERE clauses are required: Supabase's safeupdate guard rejects unqualified DELETE/UPDATE
  -- on API connections (reset_demo runs this through PostgREST).
  if v_prev_clock is null then
    delete from private.clock where singleton;
  else
    update private.clock set frozen_at = v_prev_clock where singleton;
  end if;
  perform set_config('request.jwt.claims', coalesce(v_prev_claims, ''), true);
  perform set_config('request.jwt.claim.sub', coalesce(v_prev_sub, ''), true);

  select jsonb_build_object(
    'memories', (select count(*) from public.memories m where m.user_id = p_user),
    'versions', (select count(*) from public.memory_versions v where v.user_id = p_user),
    'multi_version_memories', (select count(*) from (select v.memory_id from public.memory_versions v
                                 where v.user_id = p_user group by v.memory_id having count(*) > 1) s),
    'corrections', (select count(*) from public.memory_versions v where v.user_id = p_user and v.change_type = 'correct'),
    'retractions', (select count(*) from public.memory_versions v where v.user_id = p_user and v.change_type = 'retract'),
    'decisions_with_history', (select count(*) from public.memories m where m.user_id = p_user and m.kind = 'decision'
                                 and exists (select 1 from public.memory_versions v where v.memory_id = m.id and v.change_type in ('update', 'correct'))),
    'links', (select count(*) from public.memory_links l where l.user_id = p_user),
    'current_links', (select count(*) from public.memory_links l where l.user_id = p_user and l.sys_to is null),
    'links_ended_in_valid_time', (select count(*) from public.memory_links l where l.user_id = p_user and l.sys_to is null and l.valid_to is not null),
    'conflicts', (select count(*) from public.conflicts c where c.user_id = p_user),
    'contradictions', (select count(*) from public.conflicts c where c.user_id = p_user and c.relation = 'contradicts'),
    'open_conflicts', (select count(*) from public.conflicts c where c.user_id = p_user and c.status = 'open'),
    'sources', (select count(*) from public.sources s where s.user_id = p_user),
    'chunks', (select count(*) from public.source_chunks c where c.user_id = p_user),
    'evidence', (select count(*) from public.evidence e where e.user_id = p_user),
    'review_batches', (select count(*) from public.review_batches b where b.user_id = p_user),
    'proposals', (select count(*) from public.proposals x where x.user_id = p_user),
    'pending_proposals', (select count(*) from public.proposals x where x.user_id = p_user and x.status = 'pending'),
    'council_sessions', (select count(*) from public.council_sessions c where c.user_id = p_user),
    'council_turns', (select count(*) from public.council_turns t where t.user_id = p_user)
  ) into v_counts;
  return v_counts;
end $seed$;

revoke all on function private.seed_demo(uuid) from public, anon, authenticated, service_role;

-- SECURITY DEFINER — justification: clients cannot delete their append-only history (no DELETE grant
-- on versions, links, evidence, proposals, council data, usage or audit rows) and cannot write the
-- clock, yet a guest must be able to restore the demo. Callable only by a signed-in user whose
-- OWN profile is flagged is_demo (a flag clients cannot set); every statement is restricted to
-- user_id = auth.uid(), so no other account is ever touched. Bounded: it deletes only that account's
-- rows and re-creates the fixed-size fixture; at most one reset per 2 minutes; usage records are
-- kept so a reset never refills the AI budgets. Every call ends in the same seed state.
-- Storage: demo sources are pasted notes (no storage objects); paths of any uploaded files are
-- returned so the server can remove those objects through the Storage API.
create or replace function public.reset_demo() returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_uid uuid := private.require_user();
  v_paths text[];
  v_seed jsonb;
begin
  if not coalesce((select p.is_demo from public.profiles p where p.user_id = v_uid), false) then
    raise exception 'reset is only available for the demo account' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtext('pios.seed_demo'));
  -- Throttle: one reset per account every 2 minutes (each reset re-seeds ~100 rows).
  if exists (select 1 from public.audit_log a where a.user_id = v_uid and a.action = 'reset_demo'
              and a.created_at > private.now() - interval '2 minutes') then
    raise exception 'the demo was reset moments ago' using errcode = '55P03';
  end if;
  select coalesce(array_agg(s.storage_path order by s.storage_path), '{}') into v_paths
    from public.sources s where s.user_id = v_uid and s.storage_path is not null;

  -- Leaves first, so no cascade has to rewrite an append-only row on its way out.
  delete from public.evidence where user_id = v_uid;
  delete from public.conflicts where user_id = v_uid;
  delete from public.council_turns where user_id = v_uid;
  delete from public.council_sessions where user_id = v_uid;
  delete from public.messages where user_id = v_uid;
  delete from public.conversations where user_id = v_uid;
  delete from public.memories where user_id = v_uid;          -- cascades versions and links
  delete from public.proposals where user_id = v_uid;
  delete from public.review_batches where user_id = v_uid;
  delete from public.sources where user_id = v_uid;           -- cascades chunks
  delete from public.dream_runs where user_id = v_uid;
  -- usage_events are kept: they back the hourly and daily AI budgets, so a reset must not refill them.
  -- Reset entries in the audit log are kept too (they back the throttle above).
  delete from public.audit_log where user_id = v_uid and action <> 'reset_demo';

  v_seed := private.seed_demo(v_uid);
  insert into public.audit_log (user_id, action, target_type, target_id) values (v_uid, 'reset_demo', 'profiles', v_uid);
  return jsonb_build_object('seeded', v_seed, 'storage_paths_to_remove', to_jsonb(v_paths));
end $$;

revoke all on function public.reset_demo() from public, anon, authenticated, service_role;
grant execute on function public.reset_demo() to authenticated;
`;
}

// Files keep whatever version prefix they already have (the remote history assigns versions at apply
// time and local filenames are aligned to it); new files get a default prefix.
function targetPath(name, i) {
  const dir = path.join(ROOT, "supabase/migrations");
  const existing = readdirSync(dir).find((f) => f.replace(/^\d+_/, "") === `${name}.sql`);
  if (existing) return path.join(dir, existing);
  const base = name === "demo_seed_core" ? "20261201130000" : String(20261201120100 + 1 + i);
  return path.join(dir, `${base}_${name}.sql`);
}

function main() {
  const fixtureText = readFileSync(path.join(ROOT, FIXTURE), "utf8");
  let files;
  try {
    files = render(fixtureText);
  } catch (e) {
    if (e instanceof FixtureError || e instanceof SyntaxError) { console.error(`fixture error — ${e.message}`); process.exit(1); }
    throw e;
  }
  const check = process.argv.includes("--check");
  let stale = false;
  files.forEach((f, i) => {
    const out = targetPath(f.name, i);
    const rel = path.relative(ROOT, out);
    if (check) {
      const current = existsSync(out) ? readFileSync(out, "utf8") : "";
      if (current !== f.sql) { console.error(`${rel} is out of date — run: npm run demo:build`); stale = true; }
    } else {
      writeFileSync(out, f.sql);
      console.log(`wrote ${rel} (${Buffer.byteLength(f.sql, "utf8")} bytes)`);
    }
  });
  if (stale) process.exit(1);
  if (check) console.log(`demo seed migrations (${files.length}) are up to date with ${FIXTURE}`);
  console.log(`fixture: ${JSON.stringify(stats)}`);
}

main();

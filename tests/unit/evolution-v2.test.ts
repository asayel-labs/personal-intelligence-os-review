import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { classifyTransition, labelVersion, stateOf } from "../../lib/evolution/labels.ts";
import { ruleDomain } from "../../lib/evolution/facets.ts";
import { normalize, tokens } from "../../lib/evolution/text.ts";
import { buildChapters, buildEvents, buildInsights, buildRecord, comparePeriods, isEvolution, summarize } from "../../lib/evolution/model.ts";
import { replay, type Fixture } from "../../lib/evolution/replay.ts";

const fx = JSON.parse(readFileSync(new URL("../../eval/sets/v2/evolution.json", import.meta.url), "utf8")) as Fixture & {
  gold: {
    evolution_events: { must: [string, string, string | null, string][]; must_not_be_evolution: [string, string, string][] };
    domains: Record<string, string>;
    compare: { a: { start: string; end: string }; b: { start: string; end: string }; status: Record<string, string>; state: Record<string, string>; absent: string[]; unknown_in_a: string[]; unknown_in_b: string[] };
    insights: { persistent_goal: string[]; changed_goal: string[]; skill_across_projects: Record<string, string[]> };
    as_known_then: { sys: string; memory: string; began_then: string; began_now: string };
  };
};
const R = replay(fx);
const key = (memoryId: string) => memoryId.replace(/^m:/, "");
const day = (t: string) => t.slice(0, 10);

test("normalize: Arabic forms, tashkeel, digits", () => {
  assert.equal(normalize("أَفضّلُ العملَ ٢٠٢٦"), "افضل العمل 2026");
  assert.deepEqual(tokens("أبني واجهات بسيطة بـ Next.js."), ["ابني", "واجهات", "بسيطه", "next", "js"]);
});

test("state vocabulary: last mentioned state wins", () => {
  assert.equal(stateOf("مشروع نشط"), "active");
  assert.equal(stateOf("كان نشطًا ثم توقفت عنه"), "paused");
  assert.equal(stateOf("تم تسليم التطبيق"), "done");
  assert.equal(stateOf("Launched last week"), "done");
  assert.equal(stateOf("وصف عام"), null);
});

test("transition rules (one per rule)", () => {
  const v = (content: string, validFrom: string, changeType: "update" | "correct" | "retract" = "update") => ({ changeType, title: "x", content, validFrom });
  assert.equal(classifyTransition(v("a b c", "2024-01-01"), v("a b c", "2025-01-01")).label, "restatement");
  assert.equal(classifyTransition(v("a b c", "2024-01-01"), v("a b c", "2024-01-01")).label, "correction");
  assert.equal(classifyTransition(v("one thing", "2024-02-01"), v("other thing", "2024-01-01")).label, "correction");
  assert.equal(classifyTransition(v("one", "2024-01-01"), v("two", "2025-01-01", "correct")).label, "correction");
  assert.equal(classifyTransition(v("مشروع نشط", "2024-01-01"), v("مشروع مكتمل", "2025-01-01")).label, "status_change");
  assert.equal(classifyTransition(v("نموذج بحث في 2025 لعدد 100 سؤال", "2024-01-01"), v("نموذج بحث في 2025 لعدد 200 سؤال", "2025-01-01")).label, "world_change", "a changed number is substance, not wording");
  const amb = classifyTransition(v("اعمل علي تصميم واجهات تطبيقات الجوال للعملاء في الرياض بدوام كامل", "2024-01-01"), v("اعمل علي تصميم واجهات منصات الويب للعملاء في الرياض بدوام كامل", "2025-01-01"));
  assert.equal(amb.label, "world_change");
  assert.equal(amb.ambiguous, true, "partial overlap is marked for an optional AI suggestion");
  assert.equal(labelVersion({ changeType: "carry", title: "x", content: "y", validFrom: "2024-01-01" }, null), null, "carry is never a change");
});

test("domains: fixed kinds, vocabulary, people never the owner's career", () => {
  assert.equal(ruleDomain("person", "سارة", "تعمل في شركة كبيرة"), "people");
  assert.equal(ruleDomain("fact", "عملي", "موظفة في شركة تقنية"), "career");
  assert.equal(ruleDomain("decision", "Supabase", "قررنا استخدامه", new Set(["project"])), "projects");
  for (const [k, d] of Object.entries(fx.gold.domains)) {
    const op = fx.ops.find((o) => o.op === "memory" && o.key === k);
    assert.ok(op && op.op === "memory");
    assert.equal(ruleDomain(op.kind, op.title, op.content), d, `domain of ${k}`);
  }
});

test("EV: every gold-labelled change gets the gold label in the record", () => {
  const record = new Map(buildRecord(R).map((r) => [r.versionId, r]));
  let n = 0;
  fx.ops.forEach((op, i) => {
    if (op.op !== "change" || !op.gold) return;
    const id = R.changeVersion.get(i)!;
    assert.equal(record.get(id)?.label, op.gold, `ops[${i}] ${op.memory} ${op.type} → ${op.gold}`);
    n++;
  });
  assert.ok(n >= 15);
});

test("ET: evolution events as known now match the gold, nothing else counts as evolution", () => {
  const events = buildEvents(R).filter(isEvolution);
  const got = new Set(events.map((e) => `${key(e.memoryId)}|${e.phase}|${e.phase === "changed" ? e.label : ""}|${day(e.at)}`));
  const want = new Set(fx.gold.evolution_events.must.map(([k, p, l, d]) => `${k}|${p}|${p === "changed" ? l : ""}|${d}`));
  assert.deepEqual([...want].filter((w) => !got.has(w)), [], "missing gold events");
  assert.deepEqual([...got].filter((g) => !want.has(g)), [], "events that are not in the gold");
  for (const [k, d] of fx.gold.evolution_events.must_not_be_evolution) {
    assert.ok(!events.some((e) => key(e.memoryId) === k && e.phase === "changed" && day(e.at) === d), `${k} ${d} is not evolution`);
  }
});

test("ET: events are ordered on valid time and carry when they were recorded", () => {
  const events = buildEvents(R);
  for (let i = 1; i < events.length; i++) assert.ok(Date.parse(events[i - 1].at) <= Date.parse(events[i].at));
  const nlp = events.find((e) => key(e.memoryId) === "nlp" && e.phase === "changed")!;
  assert.equal(day(nlp.knownSince), "2026-06-05", "knownSince is the first record of the memory, not the event date");
});

test("ET leak probe: as known then vs as known now", () => {
  const g = fx.gold.as_known_then;
  const then = buildEvents(R, new Date(g.sys).toISOString()).find((e) => key(e.memoryId) === g.memory && e.phase === "began");
  const now = buildEvents(R).find((e) => key(e.memoryId) === g.memory && e.phase === "began");
  assert.equal(day(then!.at), g.began_then);
  assert.equal(day(now!.at), g.began_now);
  const later = buildEvents(R, new Date(g.sys).toISOString()).filter((e) => Date.parse(e.knownSince) > Date.parse(g.sys));
  assert.deepEqual(later, [], "nothing recorded after the as-of point is visible");
});

test("EC: comparing 2024 with 2026 matches the gold, unknown is not absent", () => {
  const g = fx.gold.compare;
  const c = comparePeriods(R, g.a, g.b);
  const items = new Map(c.domains.flatMap((d) => d.items).map((i) => [key(i.memoryId), i]));
  for (const [k, s] of Object.entries(g.status)) assert.equal(items.get(k)?.status, s, `status of ${k}`);
  for (const [k, s] of Object.entries(g.state)) assert.equal(items.get(k)?.state, s, `state of ${k}`);
  for (const k of g.absent) assert.ok(!items.has(k), `${k} is not part of either period`);
  assert.deepEqual(c.domains.filter((d) => d.unknownInA).map((d) => d.domain).sort(), [...g.unknown_in_a].sort());
  assert.deepEqual(c.domains.filter((d) => d.unknownInB).map((d) => d.domain).sort(), [...g.unknown_in_b].sort());
  assert.equal(c.insufficient, null);
  const empty = comparePeriods(R, { start: "2020-01-01T00:00:00Z", end: "2021-01-01T00:00:00Z" }, g.b);
  assert.equal(empty.insufficient, "a", "a period with no knowledge is reported as insufficient");
});

test("EI: insights match the gold and every basis id exists", () => {
  const events = buildEvents(R);
  const chapters = buildChapters(R, events);
  const ins = buildInsights(R, events, chapters);
  const ids = new Set(R.versions.map((v) => v.id));
  for (const i of ins) for (const b of i.basis) assert.ok(ids.has(b), `basis ${b} exists`);
  const g = fx.gold.insights;
  assert.deepEqual(ins.filter((i) => i.type === "persistent_goal").map((i) => key((i as { memoryId: string }).memoryId)).sort(), [...g.persistent_goal].sort());
  assert.deepEqual([...new Set(ins.filter((i) => i.type === "changed_goal").map((i) => key((i as { memoryId: string }).memoryId)))].sort(), [...g.changed_goal].sort());
  const skills = Object.fromEntries(ins.filter((i) => i.type === "skill_across_projects").map((i) => {
    const s = i as { skillId: string; projectIds: string[] };
    return [key(s.skillId), s.projectIds.map(key)];
  }));
  assert.deepEqual(skills, g.skill_across_projects);
});

test("chapters: ≤ 8, contiguous, each with ≥ 2 evolution events, unknown domains named", () => {
  const events = buildEvents(R);
  const ch = buildChapters(R, events);
  assert.ok(ch.length >= 2 && ch.length <= 8);
  for (let i = 1; i < ch.length; i++) assert.equal(ch[i - 1].end, ch[i].start);
  for (const c of ch) assert.ok(c.events.length >= 2);
  for (const c of ch) for (let i = 1; i < c.events.length; i++) assert.ok(c.events[i - 1].at <= c.events[i].at, "time order inside a chapter");
  assert.ok(ch.every((c) => !c.prologue), "no long silence in the main set: no prologue");
  assert.equal(ch.reduce((n, c) => n + c.events.length, 0), events.filter(isEvolution).length, "every evolution event is in exactly one chapter");
  assert.ok(ch[0].unknownDomains.includes("education"), "the first chapter knows nothing about education yet");
});

test("owner's label wins over rules and removes a non-change from the story", () => {
  const i = fx.ops.findIndex((o) => o.op === "change" && o.memory === "figma");
  const id = R.changeVersion.get(i)!;
  const withOverride = { ...R, labelOverrides: new Map([[id, { value: "correction" as const, method: "user" as const }]]) };
  const ev = buildEvents(withOverride).find((e) => e.versionId === id);
  assert.equal(ev?.label, "correction");
  assert.ok(!isEvolution(ev!), "a correction is not evolution");
});

test("summary: composed only from events, insights and the record", async () => {
  const { summarize } = await import("../../lib/evolution/model.ts");
  const events = buildEvents(R);
  const ins = buildInsights(R, events, buildChapters(R, events));
  const s = summarize(events, ins, buildRecord(R));
  assert.equal(s.count, events.filter(isEvolution).length);
  assert.equal(day(s.start!), "2024-01-10");
  assert.equal(s.corrections, 2, "the two corrections of the gold set");
  assert.ok(s.strongest.every(({ event: e }) => e.phase === "changed" && isEvolution(e)));
  assert.equal(new Set(s.strongest.map(({ event: e }) => e.memoryId)).size, s.strongest.length, "one entry per memory");
  const role = s.strongest.find(({ event: e }) => key(e.memoryId) === "role");
  assert.equal(role?.times, 3, "the job changed three times; told once, with its count");
  for (let i = 1; i < s.strongest.length; i++) assert.ok(s.strongest[i - 1].event.at <= s.strongest[i].event.at, "in time order");
  assert.deepEqual(s.steady.map(key), ["goal-ai"]);
  assert.ok(s.domains.length > 0 && s.domains.length <= 3);
});

// ── Hard set (owner request 2026-12-21) ─────────────────────────────────────
const hx = JSON.parse(readFileSync(new URL("../../eval/sets/v2/evolution-hard.json", import.meta.url), "utf8")) as Fixture & {
  gold: { conflicted: string[]; known_late: string[]; story_never_certain: string[]; domains: Record<string, string> };
};
const H = replay(hx);

test("hard set: each change gets the expected kind and certainty", () => {
  const record = new Map(buildRecord(H).map((r) => [r.versionId, r]));
  hx.ops.forEach((op, i) => {
    if (op.op !== "change") return;
    const expect = op.expect!;
    const r = record.get(H.changeVersion.get(i)!)!;
    const what = `ops[${i}] ${op.memory}: ${r.label}/${r.rule}${r.ambiguous ? "/uncertain" : ""}, expected ${expect}`;
    if (expect === "certain_change") assert.ok(r.label === "world_change" && !r.ambiguous, what);
    else if (expect === "change_any") assert.ok(r.label === "world_change" || r.label === "status_change", what);
    else if (expect === "uncertain_or_rewording") assert.ok(r.label === "rewording" || (r.label === "world_change" && r.ambiguous), what);
    else assert.equal(r.label, expect, what);
  });
});

test("hard set: a difference without a decisive signal is never a certain change", () => {
  for (const e of buildEvents(H)) {
    if (e.phase !== "changed" || e.labelMethod !== "rule") continue;
    if (e.rule === "unexplained_difference" || e.rule === "partial_overlap") assert.equal(e.ambiguous, true, `${e.memoryId} ${e.rule}`);
  }
  const reading = buildEvents(H).filter((e) => key(e.memoryId) === "reading" && e.phase === "changed");
  assert.ok(reading.every((e) => e.ambiguous), "a paraphrase in other words stays uncertain");
});

test("hard set: open contradictions are marked and kept out of the narrative's strongest changes", () => {
  const events = buildEvents(H);
  for (const k of hx.gold.conflicted) assert.ok(events.some((e) => key(e.memoryId) === k && e.conflicted), `${k} is marked as contradicted`);
  const s = summarize(events, buildInsights(H, events, buildChapters(H, events)), buildRecord(H));
  assert.ok(s.strongest.every(({ event: e }) => !e.ambiguous && !e.conflicted));
  assert.ok(s.unsettled >= 3, "uncertain and contradicted events are counted as unsettled");
});

test("hard set: an old fact recorded late sits at its valid date and says when it was learned; chapters stay bounded", () => {
  const events = buildEvents(H);
  const deg = events.find((e) => key(e.memoryId) === "degree" && e.phase === "began")!;
  assert.equal(deg.at.slice(0, 10), "2019-06-01");
  const ch = buildChapters(H, events);
  assert.ok(ch.length >= 1 && ch.length <= 8);
  assert.equal(ch.reduce((n, c) => n + c.events.length, 0), events.filter(isEvolution).length);
  assert.ok(ch[0].prologue, "the 2019 fact, followed by years of silence, is a prologue");
  assert.deepEqual(ch[0].events.map((e) => key(e.memoryId)), ["degree"]);
  assert.ok(ch[1].start.startsWith("2025"), "chapter 1 starts where the story resumes, not in 2019");
  assert.ok(ch[0].unknownDomains.length > 0, "the prologue knows almost nothing: named as unknown");
});

test("hard set: domains", () => {
  const ds = new Map(buildEvents(H).map((e) => [key(e.memoryId), e.domain]));
  for (const [k, d] of Object.entries(hx.gold.domains)) assert.equal(ds.get(k), d, k);
});

test("an event behind a carried copy cites the version its author wrote, with its reason and record time", () => {
  const i = fx.ops.findIndex((o) => o.op === "change" && o.memory === "role" && o.valid_from === "2024-09-01");
  const written = R.changeVersion.get(i)!;
  const ev = buildEvents(R).find((e) => key(e.memoryId) === "role" && e.phase === "changed" && day(e.at) === "2024-09-01")!;
  assert.equal(ev.versionId, written, "evidence points at the authored version, not the carry");
  assert.equal(ev.ambiguous, false, "the author's reason travels through the carry");
  const withOverride = { ...R, labelOverrides: new Map([[written, { value: "rewording" as const, method: "user" as const }]]) };
  assert.ok(!buildEvents(withOverride).some((e) => e.versionId === written && e.phase === "changed"), "an owner label on the authored version reaches the carried period");
});

test("a change is named by its titles at the time, from → to", async () => {
  const { changeName } = await import("../../lib/evolution/narrative.ts");
  const S = { fromTo: "{subject}: من {a} إلى {b}", fromToWhole: "من «{a}» إلى «{b}»" };
  assert.equal(changeName("نطاق المشروع: مساعد محادثة", "نطاق المشروع: بحث دلالي", S, "x"), "نطاق المشروع: من مساعد محادثة إلى بحث دلالي");
  assert.equal(changeName("عمل بدوام كامل", "عمل حر", S, "x"), "من «عمل بدوام كامل» إلى «عمل حر»");
  assert.equal(changeName("pgvector", "pgvector", S, "x"), "pgvector");
  assert.equal(changeName(null, null, S, "الحالي"), "الحالي");
});

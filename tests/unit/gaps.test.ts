// «ما لم أعرفه بعد»: the engine against its gold set, what silences a question, and how an
// answer becomes a proposal. Pure code: no database, no model.
import test from "node:test";
import assert from "node:assert/strict";
import ar from "../../lib/i18n/dictionaries/ar.ts";
import en from "../../lib/i18n/dictionaries/en.ts";
import { buildAnswer, choicesFor, type Words } from "../../lib/gaps/answer.ts";
import { findGaps, sameQuestion } from "../../lib/gaps/engine.ts";
import { loadGold } from "../../lib/gaps/gold.ts";
import { missingTopic, presentGap } from "../../lib/gaps/present.ts";
import { checkShape } from "../../lib/gaps/shape-check.ts";
import { GAP_TYPES, type Gap, type GapDecision, type GapInput } from "../../lib/gaps/types.ts";
import { planApproval } from "../../lib/ingest/candidates.ts";
import { provenanceOf } from "../../lib/memory/timeline.ts";

const gold = loadGold();
const persona = (key: string) => gold.find((p) => p.key === key)!;
const layan = persona("layan");
const ask = (over: Partial<GapInput> = {}) => findGaps({ ...layan.input, ...over });
const get = (type: string, key?: string, gaps = ask()): Gap => {
  const g = gaps.find((x) => x.type === type && (!key || x.item?.memoryId === layan.idOf(key)));
  assert.ok(g, `${type}:${key}`);
  return g;
};
const decided = (g: Gap, over: Partial<GapDecision>): GapDecision => ({
  id: "x", fingerprint: g.fingerprint, type: g.type, memoryId: g.item?.memoryId ?? null, versionId: g.item?.versionId ?? null, status: "answered",
  question: g.demand?.text ?? "س", snoozeUntil: null, snoozeCount: 0, decidedAt: "2026-12-20T00:00:00Z", ...over,
});
const day = (iso: string) => iso.slice(0, 10);
const W: Words = { ...ar.gaps.write, day };
const NOW = "2026-12-21T10:00:00Z";

for (const p of gold) {
  test(`gold ${p.key}: every important gap found, no planted non-gap asked`, () => {
    const all = findGaps(p.input);
    for (const e of p.gold.high) assert.ok(all.some((g) => g.item?.memoryId === p.idOf(e.key) && e.types.includes(g.type)), `missed ${e.key}`);
    for (const g of all) {
      if (g.item) assert.ok(!p.gold.never.includes(p.keyOf(g.item.memoryId)), `asked about ${g.item.memoryId}`);
      if (g.demand) assert.ok(!p.gold.neverDemands.includes(g.demand.text));
    }
  });
}

test("the most consequential come first, not the most numerous or oldest", () => {
  const top = ask().slice(0, 3).map((g) => g.type);
  assert.deepEqual(new Set(top), new Set(["open_decision", "deadline_passed", "asked"]));
  assert.ok(ask().every((g) => g.type === "ended" || g.affects.length > 0 || g.item?.kind === "goal"), "each says what it affects");
});

test("an unanswered question comes before a part missing from an answer", () => {
  const at = (text: string) => ask({ demands: layan.input.demands.slice(0, 1).map((d) => ({ ...d, text })) }).findIndex((g) => g.type === "asked");
  assert.ok(at("لا تظهر ميزانية جمع البيانات.") > at("كم ميزانية جمع البيانات؟"));
});

test("the same knowledge asks the same questions; one question per item", () => {
  assert.deepEqual(ask(), ask());
  const ids = ask().map((g) => g.item?.memoryId);
  assert.equal(new Set(ids).size, ids.length);
});

test("a question asked twice in other words is one question, asked twice", () => {
  assert.equal(get("asked").demand?.times, 2);
  assert.ok(sameQuestion("هل وافقت الشركة على تأجيل البدء إلى فبراير؟", "هل وافقت على التأجيل، تأجيل البدء؟"));
  assert.ok(!sameQuestion("كم دخلي الشهري؟", "هل وافقت الشركة؟"));
  assert.ok(!sameQuestion("متى إطلاق نظام الفوترة؟", "كم ميزانية إطلاق نظام الفوترة؟"), "same subject, another question");
});

test("dismissed never returns; the item stays quiet for 30 days, then other questions about it may come", () => {
  const g = get("deadline_passed", "ch3");
  const d = decided(g, { status: "dismissed" });
  assert.ok(!ask({ decisions: [d] }).some((x) => x.item?.memoryId === g.item!.memoryId));
  const old = decided(g, { status: "dismissed", decidedAt: "2025-01-01T00:00:00Z" });
  assert.ok(!ask({ decisions: [old] }).some((x) => x.fingerprint === g.fingerprint));
});

test("a dismissed question is recognised in other words", () => {
  const g = get("asked");
  const d = decided(g, { status: "dismissed", fingerprint: "asked:other:d9", memoryId: null, question: "كم ستكون تكلفة جمع البيانات؟", decidedAt: "2026-01-01T00:00:00Z" });
  assert.ok(!ask({ decisions: [d] }).some((x) => x.type === "asked"));
});

test("later: silent until the chosen date, back once, then only if the item changed", () => {
  const g = get("open_decision");
  const has = (d: Partial<GapDecision>) => ask({ decisions: [decided(g, { status: "snoozed", snoozeCount: 1, ...d })] }).some((x) => x.fingerprint === g.fingerprint);
  assert.equal(has({ snoozeUntil: "2027-01-10T00:00:00Z" }), false);
  assert.equal(has({ snoozeUntil: "2026-12-20T12:00:00Z" }), true);
  assert.equal(has({ snoozeUntil: "2026-12-20T12:00:00Z", snoozeCount: 2 }), false);
  assert.equal(has({ snoozeUntil: "2026-12-20T12:00:00Z", snoozeCount: 2, decidedAt: "2026-09-01T00:00:00Z" }), true);
});

test("an answer about one item does not raise a question about what depends on it", () => {
  const day3 = get("deadline_passed", "ch3");
  const after = { ...applied(day3, { title: day3.item!.title, content: "نص معدّل قبل الاعتماد.", valid_from: "2026-12-21T00:00:00Z" }), demands: [] };
  const about = (x: GapInput) => findGaps(x).filter((q) => q.type === "upstream_changed" && q.other?.memoryId === day3.item!.memoryId);
  assert.ok(about(after).length > 0, "the change itself would raise it");
  assert.equal(about({ ...after, decisions: [decided(day3, { decidedAt: "2026-12-21T11:00:00Z" })] }).length, 0);
});

test("a stated gap is asked about its item and quoted as the reason", () => {
  const base = get("asked");
  const v = presentGap({ ...base, demand: { ...base.demand!, text: "لا تظهر ميزانية جمع البيانات." } }, ar.gaps, day, (xs) => xs.join(" "));
  assert.ok(v.question.includes(base.item!.title) && v.question.endsWith("؟"));
  assert.ok(v.why.includes("لا تظهر ميزانية جمع البيانات."));
});

test("not important mutes the item for good, whatever the question", () => {
  const g = get("uncertain", "open-data");
  const d = decided(g, { status: "not_important", decidedAt: "2020-01-01T00:00:00Z" });
  assert.ok(!ask({ decisions: [d] }).some((x) => x.item?.memoryId === g.item!.memoryId));
});

test("private life is never asked about, even when it touches a live project", () => {
  const input = { ...layan.input, links: [...layan.input.links, { from: layan.idOf("allergy"), to: layan.idOf("thesis"), relation: "relates_to" as const, validFrom: "2026-01-01T00:00:00Z", validTo: null, sysFrom: "2026-01-01T00:00:00Z", sysTo: null }] };
  assert.ok(!findGaps({ ...input, demands: [{ id: "h", source: "assistant", at: "2026-12-10T00:00:00Z", text: "ما نوع حساسية المكسرات عندي؟", cites: [] }] }).some((g) => g.item?.memoryId === layan.idOf("allergy")));
});

test("withdrawn, merged and redacted items are never asked about", () => {
  const id = layan.idOf("grant");
  const versions = (over: object) => layan.input.versions.map((v) => (v.memoryId === id ? { ...v, ...over } : v));
  assert.ok(!ask({ versions: versions({ retracted: true }) }).some((g) => g.item?.memoryId === id));
  assert.ok(!ask({ versions: versions({ redacted: true }) }).some((g) => g.item?.memoryId === id));
  assert.ok(!ask({ memories: new Map(layan.input.memories).set(id, { ...layan.input.memories.get(id)!, merged: true }) }).some((g) => g.item?.memoryId === id));
});

test("an open conflict is settled on its own page, not asked again as doubt", () => {
  const g = get("uncertain", "open-data");
  assert.ok(!ask({ openConflicts: new Set([g.item!.versionId]) }).some((x) => x.fingerprint === g.fingerprint));
});

// ── Answers ──────────────────────────────────────────────────────────────────
const build = (g: Gap, a: Parameters<typeof buildAnswer>[1], opts = {}) => {
  const r = buildAnswer(g, a, W, NOW, opts);
  assert.ok(r.ok, JSON.stringify(r));
  return r.drafts;
};

/** The world after the owner approved the first draft. */
function applied(g: Gap, payload: Record<string, unknown>): GapInput {
  const old = layan.input.versions.find((v) => v.id === g.item!.versionId)!;
  const at = NOW;
  return {
    ...layan.input, now: "2026-12-21T12:00:00Z",
    versions: [...layan.input.versions.map((v) => (v === old ? { ...v, sysTo: at } : v)), {
      ...old, id: "new", versionNo: old.versionNo + 1, title: String(payload.title), content: String(payload.content), changeType: "update", supersedesId: old.id,
      validFrom: String(payload.valid_from), sysFrom: at, epistemic: (payload.epistemic_status as "fact") ?? old.epistemic,
    }],
  };
}

test("done: the same item, one sentence added, from the day it happened, and the question is over", () => {
  const g = get("deadline_passed", "ch3");
  const [d, ...rest] = build(g, { mode: "choice", choice: "done", date: "2026-11-14" });
  assert.equal(rest.length, 0);
  assert.equal(d.type, "version");
  assert.equal(d.payload.memory_id, g.item!.memoryId);
  assert.equal(d.payload.valid_from, "2026-11-14T00:00:00.000Z");
  assert.equal(d.payload.expected_version, g.item!.versionNo);
  assert.match(String(d.payload.content), /^تسليم الفصل الثالث[^\n]*\nاكتمل في 2026-11-14\.$/);
  assert.ok(!findGaps(applied(g, d.payload)).some((x) => x.item?.memoryId === g.item!.memoryId), "answered by the knowledge itself, even without the decision row");
});

test("postponed: the new date becomes the one that counts", () => {
  const g = get("deadline_passed", "ch3");
  const [d] = build(g, { mode: "choice", choice: "postponed", date: "2027-01-20" });
  const later = { ...applied(g, { ...d.payload, content: String(d.payload.content).replace("2027-01-20", "20 يناير 2027") }) };
  assert.ok(!findGaps(later).some((x) => x.item?.memoryId === g.item!.memoryId));
  assert.ok(findGaps({ ...later, now: "2027-01-25T00:00:00Z" }).some((x) => x.item?.memoryId === g.item!.memoryId && x.type === "deadline_passed"));
});

test("an answer that cannot be right is refused with its reason", () => {
  const g = get("deadline_passed", "ch3");
  const err = (a: Parameters<typeof buildAnswer>[1]) => { const r = buildAnswer(g, a, W, NOW); return r.ok ? "ok" : r.error; };
  assert.equal(err({ mode: "choice", choice: "done", date: "2027-01-01" }), "date_ahead");
  assert.equal(err({ mode: "choice", choice: "postponed", date: "2026-12-21" }), "date_past");
  assert.equal(err({ mode: "choice", choice: "done", date: "2026-02-30" }), "date_missing");
  assert.equal(err({ mode: "choice", choice: "linked" }), "not_offered");
  assert.equal(err({ mode: "text", text: "  " }), "empty");
});

test("a free answer to a missing question is a new item tied to what it is about", () => {
  const g = get("asked");
  const [m, l] = build(g, { mode: "text", text: "نحو 3000 ريال." });
  assert.equal(m.type, "memory");
  assert.equal(m.payload.content, "نحو 3000 ريال.");
  assert.equal(l.type, "link");
  assert.equal(l.fromPrevious, true);
  assert.equal(l.payload.to_memory_id, g.item!.memoryId);
});

test("an answer about a private item stays on that item", () => {
  const drafts = build(get("asked"), { mode: "text", text: "نحو 3000 ريال." }, { isPrivate: true });
  assert.deepEqual(drafts.map((d) => d.type), ["version"]);
});

test("wrong premise: a correction of the same period, or a withdrawal", () => {
  const g = get("uncertain", "open-data");
  const [c] = build(g, { mode: "premise", text: "المشرف اشترط بيانات ميدانية." });
  assert.equal(c.payload.change_type, "correct");
  assert.equal(c.payload.valid_from, g.item!.validFrom);
  const [r] = build(g, { mode: "premise" });
  assert.equal(r.type, "retraction");
});

test("confirmed turns an assumption into a fact with the same words; an ended period can go on", () => {
  const u = get("uncertain", "open-data");
  const [d] = build(u, { mode: "choice", choice: "confirmed" });
  assert.equal(d.payload.epistemic_status, "fact");
  assert.equal(d.payload.content, u.item!.content);
  const e = get("ended", "ra");
  const [s] = build(e, { mode: "choice", choice: "still" });
  assert.equal(s.payload.valid_from, e.item!.validTo);
  assert.notEqual(s.payload.content, e.item!.content);
});

test("review: a proposed version is applied as is or with edited words only", () => {
  const p = { id: "p", type: "version", status: "pending" as const, redacted: false, payload: { memory_id: "m", title: "أ", content: "ب", valid_from: "2026-01-01", expected_version: 3 } };
  assert.deepEqual(planApproval([p], ["p"], {}).batch, ["p"]);
  const e = planApproval([p], ["p"], { p: { title: "أ", content: "ج", memory_id: "other", expected_version: 9 } }).edited[0];
  assert.deepEqual(e.payload, { ...p.payload, content: "ج" });
  assert.equal(planApproval([p], ["p"], { p: { title: "", content: "ج" } }).skipped[0].reason, "invalid_edit");
  assert.deepEqual(planApproval([{ ...p, type: "retraction" }], ["p"], {}).batch, ["p"]);
  assert.equal(provenanceOf({ change_type: "update", proposal_id: "p", origin: "blind_spot" }), "user");
});

test("a model's rewrite is kept only when it says what the owner said", () => {
  const item = { title: "خطة الموقع", content: "الإطلاق في ديسمبر بعد التسليم." };
  const answer = "تأجل الإطلاق إلى فبراير 2027 بسبب المناقشة.";
  assert.ok(checkShape({ title: "خطة الموقع", content: "تأجل الإطلاق إلى فبراير 2027 بسبب المناقشة." }, item, answer));
  assert.ok(!checkShape({ title: "خطة الموقع", content: "تأجل الإطلاق إلى فبراير 2028 بسبب المناقشة." }, item, answer), "a changed year");
  assert.ok(!checkShape({ title: "خطة الموقع", content: "تأجل الإطلاق إلى مارس 2027 بسبب المناقشة." }, item, answer), "a changed month");
  assert.ok(!checkShape({ title: "خطة الموقع", content: "الإطلاق في ديسمبر بعد التسليم." }, item, answer), "the answer is missing");
  assert.ok(!checkShape({ title: "خطة الموقع", content: "تأجل الإطلاق لأن الفريق الجديد يحتاج ميزانية إضافية وتدريبًا مكثفًا." }, item, answer), "invented reasons");
});

test("every question names its subject and says why and what for; both dictionaries cover every type", () => {
  for (const p of gold) for (const g of findGaps(p.input)) for (const D of [ar, en]) {
    const v = presentGap(g, D.gaps, day, (xs) => xs.join(" "));
    assert.ok(v.question.length > 5 && v.why.length > 10 && v.helps.length > 10);
    assert.ok(!/[{}]|undefined/.test(Object.values(v).join(" ")), JSON.stringify(v));
    if (g.item && g.type !== "asked") assert.ok(v.question.includes(g.item.title.slice(0, 20)));
  }
  for (const D of [ar, en]) for (const t of GAP_TYPES) assert.ok(D.gaps.ask[t] && D.gaps.why[t] && D.gaps.helps[t]);
  for (const g of ask()) for (const c of choicesFor(g)) assert.ok(ar.gaps.choices[c]);
});

test("what was missing is named in the question, and only when the words name one thing", () => {
  assert.equal(missingTopic("لا توجد معلومات عن ميزانية منبر."), "ميزانية منبر");
  assert.equal(missingTopic("لا توجد معلومات عن ما إذا كان المشروع متوقفًا."), null);
  assert.equal(missingTopic("ميزانية منبر"), null);
});

test("a question is tied to an item only by a telling word they share", () => {
  const d = layan.input.demands[0];
  const text = "لا توجد معلومات عن أسباب تعثر تنفيذ المشاريع.";
  const g = ask({ demands: [{ ...d, text }] }).find((x) => x.type === "asked");
  assert.ok(!g?.item, `tied to ${g?.item?.title}`);
});

// Knowledge pack import. Synthetic pack only: the persona "Noura" is fictional.
import { test } from "node:test";
import assert from "node:assert/strict";
import { chunkText } from "../../lib/ingest/chunk.ts";
import {
  PACK_FORMAT,
  PACK_LIMITS,
  findQuote,
  parsePack,
  readMarker,
  renderPack,
  statesOf,
  summarize,
} from "../../lib/import/knowledge-pack.ts";

export function syntheticPack(over: Record<string, unknown> = {}) {
  return {
    format: PACK_FORMAT,
    version: 1,
    title: "ملف نورة المعرفي",
    status: "approved",
    approved_at: "2026-11-20",
    information_date: "2026-11-18",
    sources: [
      { ref: "q", title: "استبيان المعرفة الشخصية", kind: "questionnaire", date: "2026-11-18" },
      { ref: "cv", title: "السيرة الذاتية", kind: "cv" },
    ],
    items: [
      { ref: "int-1", kind: "interest", title: "الزراعة الذكية", content: "أهتم بأنظمة الري الذكي وتوفير المياه.", sources: ["q"] },
      {
        ref: "pref-1",
        kind: "preference",
        title: "العمل في الصباح الباكر",
        content: "أفضّل العمل العميق في الصباح الباكر قبل الاجتماعات.",
        sources: ["q"],
      },
      {
        ref: "inf-1",
        kind: "lesson",
        epistemic: "inference",
        title: "التخطيط المبكر يقلل التوتر",
        content: "يبدو أن التخطيط المبكر للمشاريع قد يسهم في تقليل التوتر قبل التسليم.",
        sources: ["q"],
      },
      {
        ref: "goal-1",
        kind: "goal",
        title: "العمل في شركة تقنية زراعية",
        content: "هدفي العمل في شركة تقنية زراعية بعد التخرج.",
        valid_from: "2026-06-01",
        history: [
          { content: "هدفي العمل في شركة استشارات تقنية.", valid_from: "2025-09-01", reason: "قبل مشروع التخرج" },
        ],
        reason: "مشروع الري الذكي غيّر اتجاهي",
      },
      {
        ref: "job-1",
        kind: "project",
        title: "تدريب صيفي في شركة حصاد",
        content: "تدريب صيفي في شركة حصاد (تواريخ غير محسومة: يونيو أو يوليو 2025).",
        status: "needs_review",
        valid_from: "2025-06-01",
        note: "الموقع والسيرة الذاتية يختلفان في تاريخ البداية",
        sources: ["cv"],
      },
    ],
    links: [
      { from: "int-1", to: "goal-1", relation: "advances_goal", reason: "الاهتمام بالري يدعم الهدف المهني", inferred: true },
      { from: "job-1", to: "int-1", relation: "relates_to", reason: "التدريب في مجال الزراعة" },
    ],
    tensions: [
      { a: "pref-1", b: "goal-1", explanation: "قد يتطلب العمل في شركة مواعيد اجتماعات صباحية.", kind: "goal_tension" },
      { a: "job-1", b: "goal-1", explanation: "توتر مفترض للاختبار.", kind: "goal_tension" },
    ],
    ...over,
  };
}

const parse = (over: Record<string, unknown> = {}) => parsePack(JSON.stringify(syntheticPack(over)));

test("valid approved pack: approved items are direct, needs_review items and their links are proposals", () => {
  const r = parse();
  assert.ok(r.ok, JSON.stringify(!r.ok && r.errors));
  const { pack } = r;
  const by = Object.fromEntries(pack.items.map((i) => [i.ref, i]));
  assert.equal(by["int-1"].direct, true);
  assert.equal(by["job-1"].direct, false);
  assert.equal(by["int-1"].epistemic, "fact", "self-description defaults to fact");
  assert.equal(by["inf-1"].epistemic, "inference", "approved inference stays an inference");
  assert.equal(by["int-1"].from, "2026-11-18T00:00:00.000Z", "information_date is the default valid_from");
  assert.equal(by["goal-1"].from, "2026-06-01T00:00:00.000Z");
  assert.equal(by["int-1"].approvedAt, "2026-11-20T00:00:00.000Z");
  assert.deepEqual(pack.links.map((l) => l.mode), ["direct", "proposal"]);
  assert.deepEqual(pack.tensions.map((t) => t.mode), ["direct", "deferred"]);
  assert.ok(r.warnings.some((w) => w.path === "tensions.1"));

  const s = summarize(pack);
  assert.equal(s.direct, 4);
  assert.equal(s.review, 1);
  assert.equal(s.versions, 5, "goal-1 has one earlier state");
  assert.equal(s.inferences, 2);
  assert.deepEqual(s.byKind, { interest: 1, preference: 1, lesson: 1, goal: 1, project: 1 });
});

test("a draft pack never writes directly", () => {
  const r = parse({ status: "draft" });
  assert.ok(r.ok);
  assert.ok(r.pack.items.every((i) => !i.direct));
  assert.ok(r.pack.links.every((l) => l.mode === "proposal"));
  assert.ok(r.pack.tensions.every((t) => t.mode === "deferred"));
  assert.ok(r.warnings.some((w) => w.path === "status"));
});

test("rejects: not JSON, wrong format, unknown refs, duplicates, bad dates, history order, missing approval date", () => {
  assert.deepEqual(parsePack("{"), { ok: false, errors: [{ path: "(root)", message: "not_json" }] });
  assert.equal(parsePack("x".repeat(PACK_LIMITS.jsonChars + 1)).ok, false);
  assert.equal(parse({ format: "other" }).ok, false);
  assert.equal(parse({ version: 2 }).ok, false);

  const errs = (over: Record<string, unknown>) => {
    const r = parse(over);
    assert.equal(r.ok, false);
    return r.ok ? "" : r.errors.map((e) => `${e.path}: ${e.message}`).join("\n");
  };
  const base = syntheticPack();
  assert.match(errs({ approved_at: undefined }), /approved_at/);
  assert.match(errs({ links: [{ from: "int-1", to: "nope", relation: "supports", reason: "x" }] }), /unknown item "nope"/);
  assert.match(errs({ links: [{ from: "int-1", to: "int-1", relation: "supports", reason: "x" }] }), /link to itself/);
  assert.match(errs({ links: [{ from: "int-1", to: "goal-1", relation: "causes", reason: "x" }] }), /links\.0\.relation/);
  assert.match(errs({ items: [...base.items, { ...base.items[0] }] }), /duplicate item ref/);
  assert.match(errs({ items: [{ ...base.items[0], sources: ["web"] }] }), /unknown source "web"/);
  assert.match(errs({ items: [{ ...base.items[0], valid_from: "2026-02-30" }] }), /invalid date/);
  assert.match(errs({ items: [{ ...base.items[0], kind: "hobby" }] }), /items\.0\.kind/);
  assert.match(errs({ items: [{ ...base.items[0], ref: "has space" }] }), /items\.0\.ref/);
  assert.match(errs({ items: [{ ...base.items[0], valid_from: "2026-05-01", valid_to: "2026-04-01" }] }), /valid_to must be after/);
  assert.match(
    errs({ items: [{ ...base.items[3], valid_from: "2025-01-01" }] }),
    /current state must start after its history/,
  );
  assert.match(
    errs({ information_date: undefined, approved_at: undefined, status: "draft", items: [{ ...base.items[0] }], links: [], tensions: [] }),
    /no date/,
  );
  assert.match(errs({ tensions: [{ a: "int-1", b: "int-1", explanation: "x" }] }), /two different items/);
});

test("secrets are masked before anything is rendered; sensitive patterns are reported", () => {
  const key = "sk-" + "B".repeat(24);
  const base = syntheticPack();
  const r = parse({ items: [{ ...base.items[0], content: `مفتاحي ${key} وبريدي noura@example.com` }], links: [], tensions: [] });
  assert.ok(r.ok);
  assert.ok(!JSON.stringify(r.pack).includes(key));
  assert.ok(!renderPack(r.pack).includes(key));
  assert.equal(r.pack.masked, 1);
  assert.ok(r.pack.sensitive.includes("email") && r.pack.sensitive.includes("secret"));
});

test("rendering is deterministic, labels inferences and review status, and every item can be quoted verbatim", () => {
  const r = parse();
  assert.ok(r.ok);
  const text = renderPack(r.pack);
  assert.equal(text, renderPack(r.pack));
  assert.match(text, /\[inf-1\] lesson · approved inference \(not a stated fact\)/);
  assert.match(text, /\[job-1\] project · stated by the owner · needs review/);
  assert.match(text, /Earlier state 1\/1 of \[goal-1\] · valid 2025-09-01/);
  assert.match(text, /\[int-1\] advances_goal \[goal-1\] \(approved inference, not a cause\)/);
  assert.match(text, /not a confirmed contradiction/);

  // Small chunks force items across chunk boundaries; quotes must still be verbatim.
  const chunks = chunkText(text, { target: 300, overlap: 40 }).map((c, i) => ({ id: `c${i}`, content: c.content }));
  assert.ok(chunks.length > 3);
  for (const it of r.pack.items) {
    const q = findQuote(chunks, it.content);
    assert.ok(q, it.ref);
    assert.ok(chunks.find((c) => c.id === q.chunkId)?.content.includes(q.quote));
  }
  assert.equal(findQuote(chunks, "نص غير موجود في المصدر إطلاقًا"), null);
});

test("states keep history oldest first, with approval date, basis and a resumable marker", () => {
  const r = parse();
  assert.ok(r.ok);
  const goal = r.pack.items.find((i) => i.ref === "goal-1");
  assert.ok(goal);
  const st = statesOf(r.pack, goal);
  assert.deepEqual(st.map((s) => [s.n, s.total, s.change, s.validFrom.slice(0, 10)]), [
    [1, 2, "create", "2025-09-01"],
    [2, 2, "update", "2026-06-01"],
  ]);
  assert.match(st[1].reason, /approved by the owner on 2026-11-20/);
  assert.match(st[1].reason, /مشروع الري الذكي غيّر اتجاهي/);
  assert.deepEqual(readMarker(st[0].reason), { ref: "goal-1", n: 1, total: 2 });
  assert.deepEqual(readMarker(st[1].reason), { ref: "goal-1", n: 2, total: 2 });
  assert.equal(readMarker("a reason without a marker"), null);
  for (const s of st) assert.ok(s.reason.length <= 1000);

  const inf = r.pack.items.find((i) => i.ref === "inf-1");
  assert.ok(inf);
  assert.match(statesOf(r.pack, inf)[0].reason, /approved inference/);
  const job = r.pack.items.find((i) => i.ref === "job-1");
  assert.ok(job);
  assert.match(statesOf(r.pack, job)[0].reason, /marked for review by the owner.*Note: الموقع والسيرة/);
});

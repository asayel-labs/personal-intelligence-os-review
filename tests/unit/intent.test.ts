// Self-questions (./lib/retrieval/intent): recognised from generic phrasing, mapped to memory kinds,
// never to third parties, and ranked by stems, kind and recency. Pure: no database, no AI.
import { test } from "node:test";
import assert from "node:assert/strict";
import { rankForIntent, selfIntent, type IntentCandidate } from "../../lib/retrieval/intent.ts";

test("the five owner questions are understood by intent, not by their words", () => {
  assert.equal(selfIntent("نبذة عني")?.intent, "profile");
  assert.equal(selfIntent("من أنا؟")?.intent, "profile");
  assert.equal(selfIntent("ما خبراتي المهنية؟")?.intent, "experience");
  assert.equal(selfIntent("ما المشاريع التي عملت عليها؟")?.intent, "projects");
  assert.equal(selfIntent("ما مهاراتي؟")?.intent, "skills");
  assert.equal(selfIntent("Tell me about myself")?.intent, "profile");
  assert.equal(selfIntent("What are my skills?")?.intent, "skills");
  assert.equal(selfIntent("which projects have I worked on")?.intent, "projects");
});

test("ordinary questions are left to lexical and vector ranking", () => {
  for (const q of ["ما قراري بشأن الانتقال؟", "متى بدأ مشروع المكتبة؟", "من هي سارة؟", "What did I decide about the move?", "مهارات التفاوض"]) {
    assert.equal(selfIntent(q), null, q);
  }
});

test("a self-answer never draws on people (third parties)", () => {
  for (const q of ["نبذة عني", "ما خبراتي؟", "ما مشاريعي؟", "ما مهاراتي؟"]) assert.ok(!selfIntent(q)!.kinds.includes("person"), q);
});

const row = (memoryId: string, kind: IntentCandidate["kind"], title: string, content = "", validFrom = "2024-01-01"): IntentCandidate => ({ memoryId, kind, title, content, validFrom });

test("ranking: stem hits first, then kind priority, then recency; other kinds dropped", () => {
  const plan = selfIntent("ما مهاراتي؟")!;
  const ranked = rankForIntent(plan, [
    row("p", "person", "مهارات صديقة"),
    row("f-old", "fact", "ملاحظة", "", "2020-01-01"),
    row("f-new", "fact", "ملاحظة", "", "2025-01-01"),
    row("s", "skill", "تحليل البيانات"),
    row("hit", "fact", "مهارة العرض", "أتقن الأدوات"),
  ], 10);
  assert.deepEqual(ranked.map((r) => r.memoryId), ["hit", "s", "f-new", "f-old"]);
});

test("ranking keeps a profile varied: at most perKind of one kind before the others", () => {
  const plan = selfIntent("نبذة عني")!;
  const rows = [...Array(6)].map((_, i) => row(`f${i}`, "fact", "خبرة عمل", "", `2024-0${i + 1}-01`)).concat(row("g", "goal", "هدف"));
  const ranked = rankForIntent(plan, rows, 5, 3);
  assert.ok(ranked.slice(0, 4).some((r) => r.memoryId === "g"), "the goal is not pushed out by facts");
  assert.equal(ranked.length, 5);
});

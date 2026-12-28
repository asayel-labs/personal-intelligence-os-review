// Council result organiser (lib/council/result): most important first, nothing lost, no Markdown,
// no repeats. Pure: stored outputs only, no AI call.
import { test } from "node:test";
import assert from "node:assert/strict";
import { clip, dedupe, lead, organizeResult, plainText, sentences, similar, SUMMARY_LIMITS } from "../../lib/council/result.ts";
import type { CheckedClaim } from "../../lib/evidence/types.ts";

const ok = { type: "version" as const, id: "00000000-0000-4000-8000-000000000001", ok: true };
const claim = (kind: CheckedClaim["kind"], text: string, cites = 0, downgraded?: CheckedClaim["downgraded"]): CheckedClaim => ({
  kind, proposedKind: kind, text, citations: Array.from({ length: cites }, () => ok), ...(downgraded ? { downgraded } : {}),
});

test("Markdown markers are removed, words kept", () => {
  assert.equal(plainText("**الاستمرار** في العمل الحر"), "الاستمرار في العمل الحر");
  assert.equal(plainText("## التوصية\n- أولاً: __التأجيل__\n* ثانياً `خطة`"), "التوصية\nأولاً: التأجيل\nثانياً خطة");
  assert.equal(plainText("انظر [الملاحظة](https://x.y/z) هنا"), "انظر الملاحظة هنا");
  assert.equal(plainText("نص ** مبتور"), "نص مبتور");
  assert.equal(plainText("3 * 4 = 12"), "3 * 4 = 12", "a lone asterisk inside text is not Markdown");
});

test("sentences and clip: Arabic and Latin end marks, word-boundary cut", () => {
  assert.deepEqual(sentences("أولاً. ثانياً؟ ثالثاً"), ["أولاً.", "ثانياً؟", "ثالثاً"]);
  assert.deepEqual(clip("أ. ب. ج.", 2, 100), { text: "أ. ب.", clipped: true });
  const long = clip("كلمة ".repeat(80), 2, 50);
  assert.ok(long.clipped && long.text.length <= 51 && long.text.endsWith("…"));
  assert.deepEqual(clip("قصير.", 2, 100), { text: "قصير.", clipped: false });
});

test("similar texts are recognised across Arabic spelling variants", () => {
  assert.ok(similar("لا نعرف الراتب المعروض.", "الراتب المعروض غير معروف لنا"));
  assert.ok(!similar("هل تقبل الشركة التأجيل؟", "لا نعرف الراتب المعروض."));
  assert.deepEqual(dedupe(["هل تقبل الشركة التأجيل؟", "قبول الشركة للتأجيل غير معروف", "الراتب"]), ["هل تقبل الشركة التأجيل؟", "الراتب"]);
});

test("summary: with three or more facts, the third place shows what they mean together", () => {
  const claims = [claim("fact", "طلب المخبز البدء", 1), claim("fact", "قرارك السابق", 2), claim("fact", "موعد التسليم", 3), claim("inference", "القبول يخالف القرار وسببه قائم", 1), claim("inference", "والتأجيل يحل التعارض", 1)];
  const v = organizeResult({ recommendation: "لا تقبلي الآن.", claims, whatWouldChange: ["تأجيل البدء"], map: null });
  assert.deepEqual(v.reasons.map((c) => c.text), ["طلب المخبز البدء", "قرارك السابق", "القبول يخالف القرار وسببه قائم"]);
  assert.deepEqual(v.rest.reasons.map((c) => c.text), ["موعد التسليم", "والتأجيل يحل التعارض"], "nothing is lost");
});

test("sentences: an abbreviated title does not end one", () => {
  assert.deepEqual(sentences("وافقت د. حصة على النطاق. ثم بدأ العمل."), ["وافقت د. حصة على النطاق.", "ثم بدأ العمل."]);
});

test("summary: headline, two-line explanation, at most three ranked reasons; the rest is kept", () => {
  const claims = [
    claim("inference", "استنتاج بلا مصدر"),
    claim("fact", "**حقيقة** موثقة أولى", 1),
    claim("inference", "استنتاج موثق", 1),
    claim("fact", "حقيقة موثقة ثانية", 2),
    claim("fact", "حقيقة فقدت مصدرها", 0, "no_valid_citation"),
    claim("missing", "لا نعرف الراتب المعروض."),
    claim("assumption", "قد تقبل الشركة التأجيل.", 1),
    claim("conflict", "رأيان متعارضان", 2),
  ];
  const v = organizeResult({
    recommendation: "الاستمرار في العمل الحر حتى التسليم. ثم طلب تأجيل البدء. ثم مراجعة القرار في يناير. وتفاصيل أخرى.",
    claims, whatWouldChange: ["رفض التأجيل", "رفض التأجيل"],
    map: { agreements: ["البدء في 1 ديسمبر يتعارض مع التسليم."], disagreements: [{ point: "الدخل الثابت أم المرونة", positions: "" }], unresolved_assumptions: ["هل تقبل الشركة التأجيل؟"], missing_information: ["الراتب المعروض غير معروف"] },
  });
  assert.equal(v.headline, "الاستمرار في العمل الحر حتى التسليم.");
  assert.equal(v.explanation, "ثم طلب تأجيل البدء. ثم مراجعة القرار في يناير.");
  assert.ok(v.explanationClipped);
  assert.equal(v.reasons.length, SUMMARY_LIMITS.reasons);
  assert.deepEqual(v.reasons.map((c) => c.text), ["حقيقة موثقة أولى", "حقيقة موثقة ثانية", "استنتاج موثق"]);
  assert.deepEqual(v.rest.reasons.map((c) => c.text), ["استنتاج بلا مصدر"]);
  // Every non-firm claim with citations stays available (a downgraded fact included); an uncited missing
  // piece already listed in the summary is not repeated in the details.
  assert.deepEqual(v.rest.open.map((c) => c.kind), ["fact", "assumption", "conflict"]);
  assert.equal(v.rest.open.find((c) => c.kind === "conflict")!.citations.length, 2);
  // Gaps without repeats: the map entries that restate a claim are merged.
  assert.deepEqual(v.missing, ["لا نعرف الراتب المعروض."]);
  assert.deepEqual(v.assumptions, ["قد تقبل الشركة التأجيل."]);
  assert.equal(v.agree, "البدء في 1 ديسمبر يتعارض مع التسليم.");
  assert.deepEqual(v.differ, { point: "الدخل الثابت أم المرونة", positions: "" });
  assert.deepEqual(v.rest.whatWouldChange, ["رفض التأجيل"]);
  assert.equal(v.rest.recommendation.split(". ").length, 4, "the full recommendation is kept");
});

test("a decision title becomes the headline and the recommendation the explanation", () => {
  const v = organizeResult({ recommendation: "**التأجيل** أنسب الآن.", decisionTitle: "## تأجيل البدء إلى فبراير", claims: [claim("fact", "حقيقة", 1)], whatWouldChange: ["x"], map: null });
  assert.equal(v.headline, "تأجيل البدء إلى فبراير");
  assert.equal(v.explanation, "التأجيل أنسب الآن.");
  assert.equal(v.agree, null);
  assert.equal(v.differ, null);
});

test("gaps beyond three move to the details instead of being dropped", () => {
  const map = { agreements: [], disagreements: [], unresolved_assumptions: [], missing_information: ["الراتب", "مدة العقد", "ساعات العمل", "موقع المكتب", "تاريخ القرار"] };
  const v = organizeResult({ recommendation: "اجمع المعلومات أولاً.", claims: [claim("missing", "لا دليل كاف")], whatWouldChange: ["x"], map });
  assert.equal(v.missing.length, 3);
  assert.equal(v.missing.length + v.rest.missing.length, 6);
});

test("lead: a long one-sentence recommendation splits at the clause break, nothing dropped", () => {
  const rec = "الاستمرار في العمل الحر حتى التسليم والمناقشة، وطلب تأجيل البدء إلى فبراير ٢٠٢٧؛ إن رُفض التأجيل يُعتذر عن العرض.";
  const l = lead(rec, 90);
  assert.equal(l.head, "الاستمرار في العمل الحر حتى التسليم والمناقشة، وطلب تأجيل البدء إلى فبراير ٢٠٢٧");
  // No break of the strong kind within the limit: the comma is used, the rest moves to the explanation.
  assert.equal(lead(`${"كلمة ".repeat(12)}، ${"نص ".repeat(30)}؛ بقية`, 90).head, "كلمة ".repeat(12).trim());
  assert.equal(l.tail, "إن رُفض التأجيل يُعتذر عن العرض.");
  assert.equal(l.clipped, false);
  const v = organizeResult({ recommendation: rec, claims: [], whatWouldChange: [], map: null });
  assert.equal(v.headline, l.head);
  assert.equal(v.explanation, l.tail);
  assert.ok(!v.headline.endsWith("…"));
  assert.deepEqual(lead("قصير", 90), { head: "قصير", tail: "", clipped: false });
  assert.equal(lead("كلمة ".repeat(40).trim(), 50).clipped, true);
});

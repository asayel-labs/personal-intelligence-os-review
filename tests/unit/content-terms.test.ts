// The Arabic interface speaks one vocabulary: retired words and engineering
// terms must not come back into the copy. Feature names (العقل الحي، «شاهد عقلك يتشكّل») are allowed.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(new URL("../../lib/i18n/dictionaries/ar.ts", import.meta.url), "utf8");
// Only the string literals, without the English feature terms (`en:` keys) and the design-system specimen.
const body = src.slice(0, src.indexOf("  system: {"));
const strings = [...body.matchAll(/(?<!en): "((?:[^"\\]|\\.)*)"/g)].map((m) => m[1].replace(/\{\w+\}/g, ""));

const RETIRED: [RegExp, string][] = [
  [/ذاكرة|ذاكرتك|الذاكرتين/u, "«ذاكرة» → «معلومة» / «معرفتك»"],
  [/عقلك(?! يتشكّل)/u, "«عقلك» as storage → «معرفتك»"],
  [/الوضع المجاني|Free Mode/u, "say what is off: «الذكاء الاصطناعي متوقف»"],
  [/(^|[^A-Za-z])AI([^A-Za-z]|$)/u, "«AI» → «الذكاء الاصطناعي»"],
  [/النموذج|نموذج ذكاء|استدعاء/u, "model / call counts are engineering words"],
  [/v\{n\}|\bUTC\b|tokens|توكنز|Embeddings|فهرس/u, "versions by number, time zones, tokens and indexing stay behind the scenes"],
  [/وضع الأحلام|وضع الحلم|صندوق المعرفة/u, "one name per place: «الحلم», «صندوق الوارد»"],
  [/دفعة/u, "«دفعة» → «المقترحات» / «مراجعة واحدة»"],
  // Neutral address: actions are verbal nouns («إضافة»، «حفظ»), sentences impersonal («يمكن…»، «يلزم…»).
  [/(^|[\s«(])(اختر|اكتب|أضف|راجع|افتح|احذف|ادخل|أعد|عدّل|عدّله|اعتمده|ارفضه|تأكد|أدخل|انتظر|تحقق|استخدم|ابدأ|تابع|اسأل|ابحث|الصق|ارفع|احفظ|سجّل|قارن|اعرض|اعتمد|ارفض|حدّث|أكّد|صدّر|استورد|اربط|أغلق|ألغِ|شاهد|عرّف|أنشئ)(?=$|[\s،.:؛؟!»)])/u, "neutral address: a verbal noun or an impersonal sentence, not a masculine imperative"],
  [/(^|\s)(تريد|تفكّر|تفكر|تعتقد|تلاحظ|تستطيع)(?=$|[\s،.:؛؟!])/u, "neutral address: no gendered second-person verb"],
];

test("the Arabic copy uses the unified vocabulary", () => {
  const hits: string[] = [];
  for (const s of strings) if (s !== "اكتب إجابتك") for // the owner's own wording for this field
     (const [re, why] of RETIRED) if (re.test(s)) hits.push(`${why}: "${s.slice(0, 80)}"`);
  assert.deepEqual(hits, []);
});

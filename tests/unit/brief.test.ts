import { test } from "node:test";
import assert from "node:assert/strict";
import { brief, cleanTitle, firstSentences, langOf } from "../../lib/text/brief.ts";

// Synthetic items in the shape that imported ones have.
const PROJECT = `التصنيف: الذكاء الاصطناعي التطبيقي — APPLIED AI
الوصف [موقع-AR]: «مساعد يجيب فرق العمل من مستنداتها المعتمدة.»
الوصف [موقع-EN]: “An assistant that answers teams from their approved documents.”
المشكلة (من الهدف): تشتت المعرفة
التقنيات (وسوم): RAG، n8n`;
const TITLE = "منبر — مساعد معرفي للفرق (Minbar — Team Knowledge Assistant)";

test("a title is shown in one language, and a short Latin note is kept", () => {
  assert.equal(cleanTitle(TITLE, "ar"), "منبر — مساعد معرفي للفرق");
  assert.equal(cleanTitle(TITLE, "en"), "Minbar — Team Knowledge Assistant");
  assert.equal(cleanTitle("رمز الدخول (QR)", "ar"), "رمز الدخول (QR)");
  assert.equal(cleanTitle("UX Designer — Riwaq [LinkedIn]", "ar"), "UX Designer — Riwaq");
  assert.equal(cleanTitle("خطة السفر (بعد العيد)", "ar"), "خطة السفر (بعد العيد)");
  assert.equal(cleanTitle("[LinkedIn]", "ar"), "[LinkedIn]"); // never an empty title
});

test("a labelled record is read as its description, in the reader's language, without source marks", () => {
  assert.deepEqual(brief(PROJECT, { lang: "ar", title: TITLE }), { text: "مساعد يجيب فرق العمل من مستنداتها المعتمدة.", more: true });
  assert.equal(brief(PROJECT, { lang: "en", title: TITLE }).text, "An assistant that answers teams from their approved documents.");
});

test("dated notes lose their ids and dates; the latest two are shown", () => {
  const r = brief("- 2025-10-02 · البدء بالفرق الصغيرة. [ChatGPT K-112 · رسالة a1b2c3d4]\n- 2025-11-14 · عدم إطلاق نسخة عامة [ChatGPT P-07 · رسالة 0f9e]\n- 2026-02-03 · تأجيل تطبيق الجوال (يطابقه P-24) [ChatGPT P-11 · رسالة 77aa]", { lang: "ar", title: "قرارات" });
  assert.equal(r.text, "تأجيل تطبيق الجوال. عدم إطلاق نسخة عامة");
  assert.ok(r.more);
});

test("what only repeats the title, or defines nothing, is left out and still marked as recorded", () => {
  assert.deepEqual(brief("ورد في العلاقات المعرفية المعتمدة (القسم 08) دون تعريف مستقل: «تأخر الإنجاز».", { lang: "ar", title: "تأخر الإنجاز" }), { text: "", more: true });
  assert.equal(brief("مصممة تجربة مستخدم [موقع-AR] — شركة رواق\nUX Designer [موقع-EN] — Riwaq\nسبتمبر 2023 – مارس 2025", { lang: "ar", title: "مصممة تجربة مستخدم في شركة رواق (UX Designer — Riwaq)" }).text, "");
  assert.deepEqual(brief("", { lang: "ar" }), { text: "", more: false });
});

test("a label that is the title itself is not repeated", () => {
  assert.equal(brief("القيم والمبادئ: الصدق، الإنجاز، العائلة.", { lang: "ar", title: "القيم والمبادئ" }).text, "الصدق، الإنجاز، العائلة.");
});

test("plain writing passes through untouched, also in the other language and with a stated detail", () => {
  for (const s of ["إنهاء رسالة الماجستير في مارس 2027.", "I prefer deep work in the morning.", "الهدف: دخل شهري ثابت لا يقل عن 12 ألف ريال.", "لن أقدّم هذا الخريف؛ أعيد التفكير في يناير."])
    assert.deepEqual(brief(s, { lang: "ar", title: "ملاحظة" }), { text: s, more: false });
});

test("long text ends at a sentence, or at a word", () => {
  const s = firstSentences("الجملة الأولى عن المشروع وما يقدمه للفرق. الجملة الثانية أطول من المساحة المتاحة هنا.", 60);
  assert.deepEqual(s, { text: "الجملة الأولى عن المشروع وما يقدمه للفرق.", cut: true });
  assert.match(firstSentences("كلمة ".repeat(80), 50).text, /…$/u);
  assert.equal(firstSentences("الإصدار 3.5 صدر", 100).text, "الإصدار 3.5 صدر");
});

test("language is decided by the sentence, not by a name in it", () => {
  assert.equal(langOf("أبني بـ Next.js"), "ar");
  assert.equal(langOf("UX Designer"), "en");
  assert.equal(langOf("2023"), null);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { lexicalQuery } from "../../lib/retrieval/query.ts";

test("natural questions become an OR of their meaningful words (Arabic and English)", () => {
  assert.equal(lexicalQuery("متى آخر موعد لتسليم مشروع التخرج؟"), "آخر or موعد or لتسليم or مشروع or التخرج");
  assert.equal(lexicalQuery("Who should I talk to about pgvector?"), "talk or pgvector");
  assert.equal(lexicalQuery("pgvector"), "pgvector");
  assert.equal(lexicalQuery("وفيصل يعرف pgvector"), "فيصل or يعرف or pgvector");
});

test("bounded, de-duplicated, never empty for real input", () => {
  assert.equal(lexicalQuery("a b c d e f g h i j k l m n o p q r s t u v w x y z alpha beta", 3).split(" or ").length <= 3, true);
  assert.equal(lexicalQuery("Supabase supabase SUPABASE"), "supabase");
  assert.equal(lexicalQuery("؟"), "؟");
  assert.ok(lexicalQuery(Array.from({ length: 40 }, (_, i) => `${"كلمة".repeat(15)}${i}`).join(" ")).length <= 1000, "within the SQL limit");
});

test("a long decision question keeps the words of its last clause", () => {
  const q = lexicalQuery("هل أقبل المرحلة الثانية من تطبيق المخبز في ديسمبر، مع أني قررت ألا أقبل مشاريع عمل حر جديدة في ديسمبر، وتسليم مشروع التخرج في 8 ديسمبر؟").split(" or ");
  for (const w of ["حر", "جديدة", "تسليم", "التخرج"]) assert.ok(q.includes(w), w);
  for (const w of ["أني", "ألا"]) assert.ok(!q.includes(w), w);
});

test("a named concept searches as one unit in both languages, not as its everyday words", async () => {
  const { conceptsIn, searchNorm } = await import("../../lib/retrieval/glossary.ts");
  const q = lexicalQuery("ذكاء الأعمال");
  for (const t of ['"ذكاء اعمال"', '"business intelligence"', "bi", '"power bi"']) assert.ok(q.split(" or ").includes(t), `${t} in ${q}`);
  assert.ok(!q.split(" or ").includes("الأعمال") && !q.split(" or ").includes("ذكاء"), q);
  // Other words in the question still count.
  assert.ok(lexicalQuery("ما خبرتي في ذكاء الأعمال؟").split(" or ").includes("خبرتي"));
  // English to Arabic as well.
  assert.ok(lexicalQuery("machine learning projects").includes('"تعلم اله"'));
  // The longest phrase wins: "الذكاء الاصطناعي التوليدي" is generative AI, not AI plus a stray word.
  assert.deepEqual(conceptsIn("مشاريع الذكاء الاصطناعي التوليدي").map((c) => c.concept.en[0]), ["generative ai"]);
  // Normalisation matches the SQL side's rules.
  assert.equal(searchNorm("الأعْمـال والتعلّم"), "اعمال تعلم");
});

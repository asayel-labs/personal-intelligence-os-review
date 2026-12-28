// LIVE (costs a few cents): every structured-output schema the app sends to the AI provider is accepted in
// strict mode and the model's output passes zod validation after null-dropping.
// Run: NODE_USE_ENV_PROXY=1 node --env-file=.env.local --test tests/live/schemas.live.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import type { z } from "zod";
import { strictJsonSchema } from "../../lib/ai/schema.ts";
import { normalizeNulls } from "../../lib/ai/schema-normalize.ts";
import { answerModelSchema, supportSchema } from "../../lib/assistant/schemas.ts";
import { extractionSchema } from "../../lib/ingest/candidates.ts";
import { judgmentSchema } from "../../lib/memory/conflict-judge.ts";
import { assessmentSchema, reviewSchema, mapSchema, synthesisSchema } from "../../lib/council/protocol.ts";
import { bridgeSchema, digestSchema, duplicateSchema } from "../../lib/dream/prompts.ts";

const MODELS = { reasoning: process.env.AI_MODEL_REASONING || "gpt-5.4", fast: process.env.AI_MODEL_FAST || "gpt-5.4-mini", judge: process.env.AI_MODEL_JUDGE || "gpt-5.4-nano" };
const V = "11111111-1111-4111-8111-111111111111";
const evidence = `Evidence items (cite only these ids):\nitem version:${V} — "Graduation project stack"\nقررنا في سبتمبر استخدام Supabase بدل Firebase لأن pgvector يدعم البحث الدلالي.`;
const cases: [string, z.ZodType, string, string][] = [
  ["answer", answerModelSchema, MODELS.reasoning, `Evidence items (cite by handle):\nitem E1 — memory\ntitle: Graduation project stack\nقررنا في سبتمبر استخدام Supabase بدل Firebase لأن pgvector يدعم البحث الدلالي.\nQuestion: لماذا انتقلنا إلى Supabase؟ Return claims; facts must quote the evidence verbatim.`],
  ["support", supportSchema, MODELS.fast, `claim 0 (inference): انتقلنا لأن pgvector يدعم البحث الدلالي.\ncited text: قررنا في سبتمبر استخدام Supabase بدل Firebase لأن pgvector يدعم البحث الدلالي.\nJudge grounds and whether it follows, for claim 0.`],
  ["extraction", extractionSchema, MODELS.fast, `Chunk c1:\nفيصل زميلي يعرف pgvector وسيساعدني في الفهرسة. قررنا استخدام Supabase.\nExtract memory candidates with verbatim quotes from c1 (chunk "c1"), and links between them.`],
  ["judgment", judgmentSchema, MODELS.fast, `New version: "We use Supabase for the graduation project."\nCandidate e1: "We use Firebase for the graduation project."\nClassify the relation between the new version and each candidate, quoting both.`],
  ["assessment", assessmentSchema, MODELS.reasoning, `${evidence}\nQuestion: Should Noura keep Supabase? Give a strategic assessment with citations.`],
  ["review", reviewSchema, MODELS.fast, `Other assessments (anonymized): A: "Keep Supabase: pgvector fits." B: "Risky: team knows Firebase." C: "Try both for a week."\nName the strongest opposing argument and concede or rebut it.`],
  ["map", mapSchema, MODELS.fast, `Assessments: keep Supabase (pgvector) vs. return to Firebase (familiarity). Produce the disagreement map.`],
  ["synthesis", synthesisSchema, MODELS.reasoning, `${evidence}\nAdvisors mostly favour keeping Supabase. As chair, synthesise without adding new arguments; claims must cite the evidence.`],
  ["dream-duplicates", duplicateSchema, MODELS.fast, `Pair 1\nA1 (kind: person): "ريم — زميلتي في مشروع التخرج"\nB1 (kind: person): "ريم: تعمل معي على مشروع التخرج"\nPair 2\nA2 (kind: skill): "Next.js"\nB2 (kind: skill): "معالجة اللغة العربية"\nJudge each pair: duplicate or not, which to keep, one-sentence reason in Arabic.`],
  ["dream-bridges", bridgeSchema, MODELS.fast, `Pair 1 (unexpected)\nA1 (kind: skill): "معالجة اللغة العربية: مستوى مبتدئ"\nB1 (kind: goal): "نشر ورقة عن تقييم المساعدات العربية"\nPair 2 (same source)\nA2 (kind: person): "د. حصة — المشرفة"\nB2 (kind: project): "مشروع التخرج"\nFor each pair decide whether to connect, the relation type, direction and a one-sentence reason in Arabic.`],
  ["dream-digest", digestSchema, MODELS.reasoning, `Findings of this review:\nDecision not revisited for over 60 days: version:${V}\nMemories involved:\nitem version:${V} (kind: decision)\nقررنا في سبتمبر استخدام Supabase بدل Firebase لأن pgvector يدعم البحث الدلالي.\nWrite 3 short claims in Arabic citing the version id with verbatim quotes.`],
];

for (const [name, schema, model, prompt] of cases) {
  test(`${name} (${model}): accepted in strict mode and valid against zod`, { skip: !process.env.OPENAI_API_KEY && "no OPENAI_API_KEY" }, async () => {
    const t = Date.now();
    const res = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model, instructions: "Return only data that matches the schema. Use the language of the input.", input: [{ role: "user", content: prompt }],
        reasoning: { effort: "low" }, max_output_tokens: 6000, store: false,
        text: { format: { type: "json_schema", name: "output", schema: strictJsonSchema(schema), strict: true } },
      }),
    });
    const body = await res.json();
    assert.equal(res.status, 200, `provider rejected the schema: ${body.error?.message}`);
    const text = body.output?.find((o: { type: string }) => o.type === "message")?.content?.find((c: { type: string }) => c.type === "output_text")?.text;
    const parsed = schema.safeParse(normalizeNulls(schema, JSON.parse(text)));
    assert.equal(parsed.success, true, parsed.success ? "" : JSON.stringify(parsed.error.issues.slice(0, 3)));
    console.log(`  ${name}: ${Date.now() - t} ms, in ${body.usage?.input_tokens}, out ${body.usage?.output_tokens}`);
  });
}

import { test } from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import { strictJsonSchema } from "../../lib/ai/schema.ts";
import { normalizeNulls } from "../../lib/ai/schema-normalize.ts";
import { answerSchema, supportSchema } from "../../lib/assistant/schemas.ts";
import { extractionSchema } from "../../lib/ingest/candidates.ts";
import { judgmentSchema } from "../../lib/memory/conflict-judge.ts";
import { assessmentSchema, reviewSchema, mapSchema, synthesisSchema } from "../../lib/council/protocol.ts";
import { bridgeSchema, digestSchema, duplicateSchema } from "../../lib/dream/prompts.ts";

export const AI_SCHEMAS = {
  answerSchema, supportSchema, extractionSchema, judgmentSchema, assessmentSchema, reviewSchema, mapSchema, synthesisSchema,
  duplicateSchema, bridgeSchema, digestSchema,
};

function walk(node: unknown, path: string, visit: (n: Record<string, unknown>, p: string) => void) {
  if (!node || typeof node !== "object") return;
  const n = node as Record<string, unknown>;
  visit(n, path);
  for (const [k, v] of Object.entries((n.properties as object) ?? {})) walk(v, `${path}.${k}`, visit);
  if (n.items) walk(n.items, `${path}[]`, visit);
  for (const [i, v] of ((n.anyOf as unknown[]) ?? []).entries()) walk(v, `${path}|${i}`, visit);
}

for (const [name, schema] of Object.entries(AI_SCHEMAS)) {
  test(`${name}: strict-mode compatible (closed objects, all keys required, only supported keywords)`, () => {
    const js = strictJsonSchema(schema);
    assert.equal(js.type, "object");
    walk(js, name, (n, p) => {
      if (n.type === "object") {
        assert.equal(n.additionalProperties, false, `${p} must be closed`);
        assert.deepEqual([...(n.required as string[])].sort(), Object.keys(n.properties as object).sort(), `${p} must require every key`);
      }
      for (const k of Object.keys(n)) assert.ok(["type", "properties", "required", "items", "enum", "anyOf", "description", "additionalProperties", "const", "format"].includes(k), `${p} has unsupported keyword ${k}`);
    });
  });
}

test("optional fields become nullable, and nulls map back to absent before zod validation", () => {
  const s = z.object({ a: z.string(), b: z.string().optional(), c: z.array(z.object({ q: z.string().optional() })) });
  const js = strictJsonSchema(s) as { properties: Record<string, { type: unknown }> };
  assert.deepEqual(js.properties.b.type, ["string", "null"]);
  assert.deepEqual(js.properties.a.type, "string");
  const parsed = s.safeParse(normalizeNulls(s, { a: "x", b: null, c: [{ q: null }, { q: "y" }] }));
  assert.equal(parsed.success, true);
  assert.deepEqual(parsed.data, { a: "x", c: [{}, { q: "y" }] });
});

test("length limits are dropped from the provider schema but still enforced by zod", () => {
  const s = z.object({ t: z.string().min(2).max(5) });
  const js = strictJsonSchema(s) as { properties: { t: Record<string, unknown> } };
  assert.equal(js.properties.t.maxLength, undefined);
  assert.equal(s.safeParse(normalizeNulls(s, { t: "too long text" })).success, false);
});

test("nulls are kept where the schema allows null, dropped only for optional-not-nullable fields", () => {
  const s = z.object({ opt: z.string().optional(), nul: z.string().nullable(), both: z.string().nullable().optional(), nested: z.array(z.object({ q: z.string().optional() })) });
  assert.deepEqual(normalizeNulls(s, { opt: null, nul: null, both: null, nested: [{ q: null }] }), { nul: null, both: null, nested: [{}] });
  assert.equal(s.safeParse(normalizeNulls(s, { opt: null, nul: null, both: null, nested: [{ q: null }] })).success, true);
});

test("invented (non-UUID) citation ids are dropped, valid ones kept; the claim stays parseable", async () => {
  const { claimSchema } = await import("../../lib/evidence/types.ts");
  const ok = "11111111-1111-4111-8111-111111111111";
  const r = claimSchema.parse(normalizeNulls(claimSchema, { text: "t", kind: "fact", citations: [{ type: "version", id: "e1", quote: null }, { type: "version", id: ok, quote: "x" }] }));
  assert.deepEqual(r.citations, [{ type: "version", id: ok, quote: "x" }]);
});

test("UUID-shaped ids that are not valid UUIDs (wrong version/variant) are dropped too", async () => {
  const { claimSchema } = await import("../../lib/evidence/types.ts");
  const r = claimSchema.parse({ text: "t", kind: "inference", citations: [{ type: "chunk", id: "a1b2c3d4-e5f6-0890-1234-567890abcdef" }] });
  assert.deepEqual(r.citations, []);
});

test("limits the provider cannot enforce are stated in the description; citations are de-duplicated and bounded", async () => {
  const js = strictJsonSchema(z.object({ t: z.string().max(50), a: z.array(z.string()).max(3) })) as { properties: Record<string, { description?: string }> };
  assert.match(js.properties.t.description ?? "", /at most 50 characters/);
  assert.match(js.properties.a.description ?? "", /at most 3 items/);
  const { citationList } = await import("../../lib/evidence/types.ts");
  const id = (n: number) => `${n}1111111-1111-4111-8111-111111111111`;
  const list = citationList(4).parse([1, 1, 2, 3, 4, 5, 6].map((n) => ({ type: "version", id: id(n) })));
  assert.deepEqual(list.map((c) => c.id), [id(1), id(2), id(3), id(4)]);
});

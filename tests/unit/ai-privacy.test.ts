// Per-item AI access. Synthetic data only; the provider is a mock `fetch`, so no request
// leaves the machine and nothing is billed. The real `structured()` and `embed()` run, and the
// test reads the exact request body they would send.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { register } from "node:module";
import { z } from "zod";
import { containsFragment, normalizeForMatch, privateFragments, WINDOW } from "../../lib/ai/privacy-text.ts";

// Resolve the app's "@/…" alias and extensionless relative imports (the app is bundled by Next).
register(
  "data:text/javascript," +
    encodeURIComponent(`
      const ROOT = ${JSON.stringify(new URL("../../", import.meta.url).href)};
      const fix = (s) => (/\\.[cm]?[jt]sx?$/.test(s) ? s : s + ".ts");
      export async function resolve(s, c, next) {
        if (s.startsWith("@/")) return next(new URL(fix(s.slice(2)), ROOT).href, c);
        if ((s.startsWith("./") || s.startsWith("../")) && c.parentURL?.startsWith(ROOT + "lib/")) return next(fix(s), c);
        return next(s, c);
      }`),
  import.meta.url,
);

// ── Synthetic knowledge ──────────────────────────────────────────────────────
const PRIVATE_MEMORY = "11111111-1111-4111-8111-111111111111";
const PRIVATE_V1 = "aaaaaaaa-0000-4000-8000-000000000001";
const PRIVATE_V2 = "aaaaaaaa-0000-4000-8000-000000000002";
const PRIVATE_CHUNK = "cccccccc-0000-4000-8000-000000000001";
const PRIVATE_OLD = "تعاني ليلى من صداع نصفي مزمن وتراجع طبيبتها كل شهرين في عيادة الأعصاب.";
const PRIVATE_NOW = "خطة ليلى العلاجية الجديدة: جلسات علاج طبيعي أسبوعية منذ نوفمبر بعد موعد الطبيبة.";
const PRIVATE_TITLE = "الملف الصحي لليلى";
const ALLOWED = "تعمل ليلى مصممة منتجات في استوديو صغير وتحب الخرائط الورقية القديمة.";
const SHARED = "تراجع طبيبتها كل شهرين"; // shorter than a window: it never decides alone

type Row = Record<string, unknown>;
type Db = ReturnType<typeof fakeDb>;

/** Minimal PostgREST-shaped client: enough for the privacy fence and the usage limits. */
function fakeDb(opts: { failFence?: boolean } = {}) {
  const memories: Row[] = [
    { id: PRIVATE_MEMORY, ai_access: "private" },
    { id: "22222222-2222-4222-8222-222222222222", ai_access: "allowed" },
  ];
  const versions: Row[] = [
    { id: PRIVATE_V1, memory_id: PRIVATE_MEMORY, title: PRIVATE_TITLE, content: PRIVATE_OLD, redacted_at: null, access: "private" },
    { id: PRIVATE_V2, memory_id: PRIVATE_MEMORY, title: PRIVATE_TITLE, content: PRIVATE_NOW, redacted_at: null, access: "private" },
    { id: "bbbbbbbb-0000-4000-8000-000000000001", memory_id: "22222222-2222-4222-8222-222222222222", title: "عمل ليلى", content: ALLOWED, redacted_at: null, access: "allowed" },
  ];
  const evidence: Row[] = [{ subject_version_id: PRIVATE_V1, cited_chunk_id: PRIVATE_CHUNK }];
  const inserts: Row[] = [];
  const builder = (table: string) => {
    const filters: ((r: Row) => boolean)[] = [];
    let isInsert = false;
    const q = {
      select: () => q, limit: () => q, order: () => q, gte: () => q, head: () => q, range: () => q,
      maybeSingle: () => q.then((r) => { const { data, error } = r as { data: Row[] | null; error: unknown }; return { data: data?.[0] ?? null, error }; }),
      neq: (c: string, v: unknown) => (filters.push((r) => r[c] !== v), q),
      eq: (c: string, v: unknown) => (filters.push((r) => (c === "memories.ai_access" ? r.access === v : r[c] === v)), q),
      in: (c: string, vs: unknown[]) => (filters.push((r) => vs.includes(r[c])), q),
      is: (c: string, v: unknown) => (filters.push((r) => (r[c] ?? null) === v), q),
      not: (c: string, _op: string, v: unknown) => (filters.push((r) => (r[c] ?? null) !== v), q),
      insert: (row: Row) => ((isInsert = true), inserts.push({ table, ...row }), q),
      then: (ok: (v: unknown) => unknown, err?: (e: unknown) => unknown) => {
        if (opts.failFence && table !== "usage_events") return Promise.resolve({ data: null, error: { code: "XX000" } }).then(ok, err);
        if (isInsert) return Promise.resolve({ data: null, error: null }).then(ok, err);
        const rows = ({ memories, memory_versions: versions, evidence, usage_events: [], profiles: [{ is_demo: false }] } as Record<string, Row[]>)[table] ?? [];
        const data = rows.filter((r) => filters.every((f) => f(r)));
        return Promise.resolve({ data, error: null, count: data.length }).then(ok, err);
      },
    };
    return q;
  };
  return { from: builder, inserts };
}

// ── Mock provider ────────────────────────────────────────────────────────────
const sent: { url: string; body: string }[] = [];
function mockProvider() {
  sent.length = 0;
  process.env.PIOS_AI_MODE = "openai";
  process.env.OPENAI_API_KEY = "test-key-not-real";
  globalThis.fetch = (async (url: string | URL, init?: RequestInit) => {
    sent.push({ url: String(url), body: String(init?.body ?? "") });
    if (String(url).endsWith("/embeddings")) {
      const n = (JSON.parse(String(init?.body)).input as string[]).length;
      return new Response(JSON.stringify({ data: Array.from({ length: n }, (_, index) => ({ index, embedding: Array(1536).fill(0) })), usage: { total_tokens: 0 } }));
    }
    return new Response(JSON.stringify({
      status: "completed",
      output: [{ type: "message", content: [{ type: "output_text", text: JSON.stringify({ ok: true }) }] }],
      usage: { input_tokens: 0, output_tokens: 0 },
    }));
  }) as typeof fetch;
}

async function ai() {
  const [{ structured }, { embed }, privacy] = await Promise.all([
    import("../../lib/ai/llm.ts"),
    import("../../lib/ai/embeddings.ts"),
    import("../../lib/ai/privacy.ts"),
  ]);
  return { structured, embed, ...privacy };
}

const call = (db: Db, prompt: string) => ({
  db: db as never, userId: "u", kind: "assistant" as const, model: "gpt-5.4-mini", system: "test", prompt,
  schema: z.object({ ok: z.boolean() }), maxTokens: 50,
});

// ── Pure matching ────────────────────────────────────────────────────────────

test("fragments catch excerpts, truncations and re-spaced or diacritised copies of private text", () => {
  const frags = privateFragments([PRIVATE_OLD], [ALLOWED]);
  assert.ok(frags.length > 0);
  assert.ok(containsFragment([`…${PRIVATE_OLD.slice(10, 10 + WINDOW + 16)}…`], frags), "a mid-text excerpt is caught");
  assert.ok(containsFragment([PRIVATE_OLD.replace(/ /g, "\n  ")], frags), "whitespace changes do not hide it");
  assert.ok(containsFragment([PRIVATE_OLD.replace("صداع", "صُدَاع")], frags), "added diacritics do not hide it");
  assert.ok(!containsFragment([ALLOWED, "سؤال عادي عن العمل"], frags), "allowed text passes");
});

test("a short shared phrase never blocks allowed text; wording the owner allowed elsewhere is not private", () => {
  const frags = privateFragments([PRIVATE_OLD], [ALLOWED, `مذكرة مسموحة: ${PRIVATE_OLD.slice(0, 40)}`]);
  assert.ok(!containsFragment([SHARED], frags), "a phrase shorter than a window is not a match on its own");
  assert.ok(!containsFragment([PRIVATE_OLD.slice(0, 40)], frags), "the part shared with an allowed memory passes");
  assert.ok(containsFragment([PRIVATE_OLD.slice(30)], frags), "the rest of the private text is still caught");
});

test("titles: whole titles from 12 characters, very short titles left to layer 1", () => {
  assert.ok(containsFragment([`title: ${PRIVATE_TITLE}`], privateFragments([PRIVATE_TITLE], [])));
  assert.deepEqual(privateFragments(["اللياقة"], []), []);
  assert.equal(normalizeForMatch(" العقـــل\n\nالحي "), "العقل الحي");
});

// ── Layer 2 at the exit, through the real provider functions ─────────────────

test("structured(): a prompt carrying any version of a private memory is refused before the request is built", async () => {
  mockProvider();
  const { structured } = await ai();
  for (const text of [PRIVATE_OLD, PRIVATE_NOW, `title: ${PRIVATE_TITLE}`]) {
    await assert.rejects(structured(call(fakeDb(), `evidence:\n${text}`)), (e: Error & { reason?: string }) => e.reason === "refused");
  }
  assert.equal(sent.length, 0, "no request reached the provider");
});

test("structured(): allowed text is sent, and the request body holds no private text", async () => {
  mockProvider();
  const { structured } = await ai();
  const out = await structured(call(fakeDb(), `evidence:\n${ALLOWED}\nquestion: ${SHARED}?`));
  assert.deepEqual(out.data, { ok: true });
  assert.equal(sent.length, 1);
  const body = JSON.parse(sent[0].body) as { input: { content: string }[]; store: boolean };
  assert.ok(body.input[0].content.includes(ALLOWED));
  for (const p of [PRIVATE_OLD, PRIVATE_NOW, PRIVATE_TITLE]) assert.ok(!sent[0].body.includes(p));
  assert.equal(body.store, false);
});

test("embed(): private texts are never embedded; allowed texts are", async () => {
  mockProvider();
  const { embed } = await ai();
  await assert.rejects(embed(fakeDb() as never, "u", [ALLOWED, `${PRIVATE_TITLE}\n${PRIVATE_NOW}`]), (e: Error & { reason?: string }) => e.reason === "refused");
  assert.equal(sent.length, 0);
  const v = await embed(fakeDb() as never, "u", [ALLOWED]);
  assert.equal(v.length, 1);
  assert.equal(sent.length, 1);
  assert.ok(!sent[0].body.includes(PRIVATE_NOW));
});

test("fail closed: when the private set cannot be read, no request is sent", async () => {
  mockProvider();
  const { structured, embed } = await ai();
  await assert.rejects(structured(call(fakeDb({ failFence: true }), ALLOWED)), (e: Error & { reason?: string }) => e.reason === "refused");
  await assert.rejects(embed(fakeDb({ failFence: true }) as never, "u", [ALLOWED]), (e: Error & { reason?: string }) => e.reason === "refused");
  assert.equal(sent.length, 0);
});

// ── Layer 1: inheritance by id ───────────────────────────────────────────────

test("layer 1: every version of a private memory and the excerpts its evidence cites are excluded", async () => {
  const { loadFence, aiAllowed } = await ai();
  const fence = await loadFence(fakeDb() as never);
  assert.ok(!aiAllowed(fence, { memoryId: PRIVATE_MEMORY }));
  assert.ok(!aiAllowed(fence, { ref: { type: "version", id: PRIVATE_V1 } }), "an old version, even without its memory id");
  assert.ok(!aiAllowed(fence, { ref: { type: "chunk", id: PRIVATE_CHUNK } }), "a cited source excerpt");
  assert.ok(aiAllowed(fence, { memoryId: "22222222-2222-4222-8222-222222222222", ref: { type: "version", id: "bbbbbbbb-0000-4000-8000-000000000001" } }));
});

// ── Every provider call site goes through the fence; every AI path filters ──

test("both provider entry points check the outgoing text, and every AI path applies the fence", () => {
  const src = (f: string) => readFileSync(new URL(`../../${f}`, import.meta.url), "utf8");
  assert.match(src("lib/ai/llm.ts"), /await assertNoPrivate\(call\.db, \[call\.system, call\.prompt\]\)/);
  assert.match(src("lib/ai/embeddings.ts"), /await assertNoPrivate\(db, texts\)/);
  // Layer 1 per path (retrieval, assistant, council, dream, extraction, conflicts, indexing, writes).
  for (const [file, pattern] of [
    ["lib/retrieval/search.ts", /forAi/],
    ["lib/assistant/answer.ts", /forAi: llmConfigured\(ctx\.user\.id\)/],
    ["lib/council/runner.ts", /forAi: true/],
    ["lib/council/runner.ts", /records\.delete\(key\)/],
    ["lib/dream/runner.ts", /async function currentRows\(ctx: Ctx, forAi = true\)/],
    ["lib/ingest/extract.ts", /aiAllowed\(fence, \{ chunkId: c\.id \}\)/],
    ["lib/memory/conflicts.ts", /aiAllowed\(fence, \{ memoryId: w\.memoryId/],
    ["lib/maintenance/service.ts", /skipVersions/],
    ["lib/ingest/service.ts", /aiAllowed\(fence, \{ chunkId: c\.id \}\)/],
    ["lib/memory/service.ts", /aiAllowed\(await loadFence\(ctx\.db\), \{ memoryId \}\)/],
  ] as const) assert.match(src(file), pattern, file);
});

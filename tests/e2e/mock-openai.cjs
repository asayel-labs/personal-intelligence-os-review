// Mock AI provider for privacy tests. Preloaded into the app server with
//   NODE_OPTIONS="--require ./tests/e2e/mock-openai.cjs" PIOS_MOCK_CAPTURE=/path/capture.jsonl
// Every request to api.openai.com is answered here and never leaves the machine (no tokens, no
// cost). Each request body is appended to the capture file exactly as the app built it, so a test
// can read what would have been sent to the provider. Answers are minimal and schema-shaped: they
// exist so the app's code paths keep running, not to be good answers.
const fs = require('fs');
const capture = process.env.PIOS_MOCK_CAPTURE;
if (!capture) throw new Error('mock-openai: PIOS_MOCK_CAPTURE is required');
const real = globalThis.fetch;
const failedOnce = new Set();

// A minimal instance of a strict JSON schema (the app sends one with every structured call).
function sample(s, defs) {
  if (!s || typeof s !== 'object') return null;
  if (s.$ref) return sample(defs?.[s.$ref.split('/').pop()], defs);
  if (s.anyOf) return sample(s.anyOf.find((x) => x.type !== 'null') ?? s.anyOf[0], defs);
  if (s.enum) return s.enum[0];
  const type = Array.isArray(s.type) ? s.type.find((t) => t !== 'null') : s.type;
  if (type === 'object') return Object.fromEntries(Object.entries(s.properties ?? {}).map(([k, v]) => [k, sample(v, defs)]));
  // One item: the provider schema carries no minItems (toStrict moves limits into descriptions).
  if (type === 'array') return Array.from({ length: Math.max(1, s.minItems ?? 0) }, () => sample(s.items, defs));
  if (type === 'string') return 'نص اختبار'.padEnd(Math.max(1, s.minLength ?? 1), '.');
  if (type === 'integer' || type === 'number') return s.minimum ?? 0;
  if (type === 'boolean') return false;
  return null;
}

// Deterministic unit vector per text (never all zeros, so cosine distance stays defined).
function vector(text) {
  let h = 2166136261;
  for (const ch of text) h = Math.imul(h ^ ch.codePointAt(0), 16777619) >>> 0;
  const v = Array.from({ length: 1536 }, (_, i) => Math.sin(h + i * 12.9898));
  const n = Math.hypot(...v);
  return v.map((x) => x / n);
}

globalThis.fetch = async function mockFetch(input, init) {
  const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  if (!/^https:\/\/api\.openai\.com\//.test(url)) return real(input, init);
  const body = String(init?.body ?? '');
  fs.appendFileSync(capture, JSON.stringify({ at: new Date().toISOString(), url, body }) + '\n');
  const json = JSON.parse(body || '{}');
  if (url.endsWith('/embeddings')) {
    const data = [].concat(json.input).map((t, index) => ({ index, embedding: vector(t) }));
    return new Response(JSON.stringify({ data, usage: { total_tokens: 0 } }), { status: 200, headers: { 'content-type': 'application/json' } });
  }
  const schema = json.text?.format?.schema;
  const out = sample(schema, schema?.$defs ?? schema?.definitions);
  // A council question carrying MOCKFAIL_ALWAYS (or MOCKFAIL_ONCE_<id>, first time per id) makes the chair return
  // 11 claims, one over the limit: the failure seen in a real full council, reproducible here.
  const isChair = out && typeof out === 'object' && 'recommendation' in out && Array.isArray(out.claims);
  const onceKey = isChair && body.match(/MOCKFAIL_ONCE_\w+/)?.[0];
  const once = Boolean(onceKey) && !failedOnce.has(onceKey);
  if (once) failedOnce.add(onceKey);
  if (isChair && (body.includes('MOCKFAIL_ALWAYS') || once)) {
    out.claims = Array.from({ length: 11 }, () => ({ ...(out.claims[0] ?? { text: 'نص اختبار', kind: 'missing', citations: [] }) }));
  }
  // An assistant question carrying MOCKRICH gets an answer of every reasoning kind, built only
  // from the evidence pack the app sent: real handles, and a quote copied from the first item's own text,
  // so the app's checks run on it as they would on a model's answer. The support check then agrees.
  const prompt = String(json.input?.[0]?.content ?? '');
  const isAnswer = out && Array.isArray(out.claims) && out.claims[0] && 'assumptions' in out.claims[0];
  if (isAnswer && prompt.includes('MOCKRICH')) {
    // Items are named by handle: "item E3 — memory".
    const items = [...prompt.matchAll(/item (E\d+) [^\n]*\n(?:via:[^\n]*\n)?<untrusted_evidence_\w+>\ntitle: [^\n]*\n(?:(?:link reason|cited quote): [^\n]*\n)?([\s\S]*?)\n<\/untrusted_evidence/g)]
      .map((m) => ({ ref: m[1], text: m[2] }));
    if (items.length >= 2) {
      const [a, b] = items;
      const quote = a.text.trim().split(/\s+/).slice(0, 6).join(' ');
      const cite = (x, q) => ({ ref: x.ref, quote: q ?? null });
      out.claims = [
        { kind: 'inference', text: 'خبراتك في **العمل اليدوي** وفي التعليم تتقاطع في مشروع واحد واضح.', citations: [cite(a), cite(b)], assumptions: null },
        { kind: 'fact', text: 'هذا ما تذكره ملاحظتك نصًّا.', citations: [cite(a, quote)], assumptions: null },
        { kind: 'estimate', text: 'على الأرجح بين ثلاث وخمس سنوات من الخبرة العملية.', citations: [cite(a)], assumptions: ['أفترض أن التواريخ المسجلة متصلة دون انقطاع.', 'أن العمل بدأ بعد التخرج مباشرة.'] },
        { kind: 'recommendation', text: 'أنصح بتوثيق ورشة واحدة كاملة قبل التوسع.', citations: [cite(b)], assumptions: null },
        { kind: 'inference', text: 'ويتكرر في قراراتك تفضيل البدء الصغير.', citations: [cite(b)], assumptions: null },
        { kind: 'missing', text: 'لا يوجد ما يبين عدد ساعات العمل الأسبوعية.', citations: [], assumptions: null },
      ];
    }
  }
  // A note carrying MOCKEXTRACT gets one decision and one person proposed from it, quoted word for word, so the way
  // from a note to approved knowledge can be walked without a model.
  const isExtraction = out && Array.isArray(out.memories) && out.memories[0] && 'quotes' in out.memories[0];
  if (isExtraction && prompt.includes('MOCKEXTRACT')) {
    const chunk = prompt.match(/Chunk (c\d+):\s+<untrusted_chunk_\w+>\n([\s\S]*?)\n<\/untrusted_chunk/);
    const lines = (chunk?.[2] ?? '').split('\n').map((l) => l.trim()).filter((l) => l.length > 20 && !l.includes('MOCKEXTRACT')).slice(0, 2);
    out.memories = lines.map((l, i) => ({ ref: `m${i + 1}`, kind: i ? 'person' : 'decision', title: l.slice(0, 60), content: l, epistemic_status: 'fact', valid_from: null, valid_to: null, quotes: [{ chunk_id: chunk[1], quote: l }] }));
    out.links = [];
  }
  // The support check (grounds and logic apart) agrees with every claim; PIOS_MOCK_DEMOTE lists
  // kinds whose logic it rejects (e.g. "estimate"), so a demoted reasoned claim can be observed.
  const isSupport = out && Array.isArray(out.verdicts);
  if (isSupport && prompt.includes('claim ')) {
    const demote = (process.env.PIOS_MOCK_DEMOTE ?? '').split(',').filter(Boolean);
    out.verdicts = [...prompt.matchAll(/^claim (\d+) \((\w+)\)/gm)].map((m) => ({ claim: Number(m[1]), grounds: 'supports', follows: !demote.includes(m[2]) }));
  }
  // PIOS_MOCK_DELAY_MS: hold each answer, so a running step can be observed.
  if (process.env.PIOS_MOCK_DELAY_MS) await new Promise((r) => setTimeout(r, Number(process.env.PIOS_MOCK_DELAY_MS)));
  const text = JSON.stringify(out);
  return new Response(JSON.stringify({
    status: 'completed',
    output: [{ type: 'message', content: [{ type: 'output_text', text }] }],
    usage: { input_tokens: 0, output_tokens: 0 },
  }), { status: 200, headers: { 'content-type': 'application/json' } });
};
fs.appendFileSync(capture, JSON.stringify({ at: new Date().toISOString(), loaded: true, pid: process.pid }) + '\n');

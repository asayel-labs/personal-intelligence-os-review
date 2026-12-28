import { test } from "node:test";
import assert from "node:assert/strict";
import { validateClaims, applySupport, normalizeForQuote } from "../../lib/evidence/validate.ts";
import type { CitedRecord, Claim } from "../../lib/evidence/types.ts";

const V1 = "11111111-1111-4111-8111-111111111111";
const V2 = "22222222-2222-4222-8222-222222222222";
const C1 = "33333333-3333-4333-8333-333333333333";
const FUTURE = "44444444-4444-4444-8444-444444444444";

const records = new Map<string, CitedRecord>([
  [`version:${V1}`, { type: "version", id: V1, text: "Graduation project stack\nWe chose Supabase  for auth and pgvector.", visibleAtAsOf: true, supersededNow: false }],
  [`version:${V2}`, { type: "version", id: V2, text: "Graduation project stack\nWe use Firebase.", visibleAtAsOf: true, supersededNow: true }],
  [`chunk:${C1}`, { type: "chunk", id: C1, text: "قررنا استخدام Supabase بدل Firebase في سبتمبر.", visibleAtAsOf: true, supersededNow: false }],
  [`version:${FUTURE}`, { type: "version", id: FUTURE, text: "Recorded after the as-of point", visibleAtAsOf: false, supersededNow: false }],
]);

const claim = (c: Partial<Claim>): Claim => ({ text: "t", kind: "fact", citations: [], ...c });

test("fact with a verbatim quote (whitespace-normalised) stays a fact", () => {
  const [r] = validateClaims([claim({ citations: [{ type: "version", id: V1, quote: "We chose Supabase for auth" }] })], records);
  assert.equal(r.kind, "fact");
  assert.equal(r.citations[0].ok, true);
});

test("Arabic quote matches verbatim; a paraphrase does not", () => {
  const [ok] = validateClaims([claim({ citations: [{ type: "chunk", id: C1, quote: "قررنا استخدام Supabase" }] })], records);
  assert.equal(ok.kind, "fact");
  const [bad] = validateClaims([claim({ citations: [{ type: "chunk", id: C1, quote: "اخترنا Supabase" }] })], records);
  assert.equal(bad.kind, "uncertain");
  assert.equal(bad.citations[0].failure, "quote_mismatch");
  assert.equal(bad.proposedKind, "fact", "original kind is kept for audit");
});

test("unknown / other user's ids are rejected (not found under RLS)", () => {
  const [r] = validateClaims([claim({ citations: [{ type: "version", id: "55555555-5555-4555-8555-555555555555", quote: "x" }] })], records);
  assert.equal(r.citations[0].failure, "not_found");
  assert.equal(r.kind, "uncertain");
});

test("citations recorded after the as-of point are rejected (no future leakage)", () => {
  const [r] = validateClaims([claim({ citations: [{ type: "version", id: FUTURE, quote: "Recorded after" }] })], records);
  assert.equal(r.citations[0].failure, "not_visible_at_as_of");
  assert.equal(r.kind, "uncertain");
});

test("a fact without a quote is downgraded; an inference may cite without a quote", () => {
  const [f] = validateClaims([claim({ citations: [{ type: "version", id: V1 }] })], records);
  assert.equal(f.kind, "uncertain");
  assert.equal(f.citations[0].failure, "missing_quote");
  const [i] = validateClaims([claim({ kind: "inference", citations: [{ type: "version", id: V1 }] })], records);
  assert.equal(i.kind, "inference");
});

test("a fact resting only on superseded versions becomes outdated", () => {
  const [r] = validateClaims([claim({ citations: [{ type: "version", id: V2, quote: "We use Firebase." }] })], records);
  assert.equal(r.kind, "outdated");
  assert.equal(r.downgraded, "outdated_source");
});

test("missing claims carry no citations and are left alone", () => {
  const [r] = validateClaims([claim({ kind: "missing", text: "No record of who knows pgvector." })], records);
  assert.equal(r.kind, "missing");
});

test("layer 2 cannot upgrade, only downgrade", () => {
  const [base] = validateClaims([claim({ citations: [{ type: "version", id: V1, quote: "We chose Supabase" }] })], records);
  assert.equal(applySupport(base, "does_not_support").kind, "uncertain");
  assert.equal(applySupport(base, "partial").kind, "inference");
  assert.equal(applySupport(base, "supports").kind, "fact");
  const [unc] = validateClaims([claim({ citations: [] })], records);
  assert.equal(applySupport(unc, "supports").kind, "uncertain", "support never rescues a claim that failed layer 1");
});

test("normalisation is NFC + whitespace only", () => {
  assert.equal(normalizeForQuote("  a\n\tb  "), "a b");
  assert.equal(normalizeForQuote("é"), "é");
  assert.notEqual(normalizeForQuote("Supabase"), normalizeForQuote("supabase"));
});

test("a fact needs a meaningful quote: one word or a few letters found anywhere prove nothing", async () => {
  const { meaningfulQuote } = await import("../../lib/evidence/validate.ts");
  assert.equal(meaningfulQuote("ال"), false);
  assert.equal(meaningfulQuote("Supabase"), false);
  assert.equal(meaningfulQuote("We chose Supabase"), true, "three words");
  assert.equal(meaningfulQuote("قررنا استخدام Supabase"), true);
  const [short] = validateClaims([claim({ citations: [{ type: "version", id: V1, quote: "We" }] })], records);
  assert.equal(short.citations[0].failure, "quote_too_short");
  assert.equal(short.kind, "uncertain");
  const [inf] = validateClaims([claim({ kind: "inference", citations: [{ type: "version", id: V1, quote: "We" }] })], records);
  assert.equal(inf.citations[0].ok, true, "short quotes are fine for non-fact citations");
});

test("provenance travels with the checked citation and never changes the verdict", () => {
  const P = "55555555-5555-4555-8555-555555555555";
  const withProv = new Map(records);
  withProv.set(`version:${P}`, {
    type: "version", id: P, text: "Goal\nShip the portfolio.", visibleAtAsOf: true, supersededNow: false,
    origin: "inbox", viaProposal: true, sourceTitle: "Profile pack",
  });
  const [r] = validateClaims([claim({ citations: [{ type: "version", id: P, quote: "Ship the portfolio." }] })], withProv);
  assert.equal(r.kind, "fact");
  assert.deepEqual(
    { origin: r.citations[0].record?.origin, via: r.citations[0].record?.viaProposal, src: r.citations[0].record?.sourceTitle },
    { origin: "inbox", via: true, src: "Profile pack" },
  );
  const [bad] = validateClaims([claim({ citations: [{ type: "version", id: P, quote: "Ship the website." }] })], withProv);
  assert.equal(bad.citations[0].ok, false);
  assert.equal(bad.citations[0].record?.viaProposal, true);
});

test("the version used and its two times travel with the citation, apart and unchanged (DD6)", () => {
  const withTime = new Map(records);
  withTime.set(`version:${V1}`, { ...records.get(`version:${V1}`)!, versionNo: 3, recordedAt: "2026-11-20T10:00:00Z", validFrom: "2026-09-15T00:00:00Z" });
  const [r] = validateClaims([claim({ citations: [{ type: "version", id: V1, quote: "We chose Supabase for auth" }] })], withTime);
  assert.equal(r.kind, "fact");
  assert.equal(r.citations[0].record?.versionNo, 3);
  // Record time is never replaced by valid time (an import date must not read as the event date).
  assert.equal(r.citations[0].record?.recordedAt, "2026-11-20T10:00:00Z");
  assert.equal(r.citations[0].record?.validFrom, "2026-09-15T00:00:00Z");
  // A failed citation keeps them too, so the panel can still say which version it pointed at.
  const [bad] = validateClaims([claim({ citations: [{ type: "version", id: V1, quote: "nowhere in the text" }] })], withTime);
  assert.equal(bad.citations[0].ok, false);
  assert.equal(bad.citations[0].record?.versionNo, 3);
});

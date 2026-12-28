import { test } from "node:test";
import assert from "node:assert/strict";
import { normQuestion, reusableClaims, sameAsOf, sameRetrieval } from "../../lib/assistant/reuse.ts";

const ok = { type: "version", id: "v1", ok: true };

test("normQuestion: NFC, whitespace and case only — different wording is a different question", () => {
  assert.equal(normQuestion("  متى   الاجتماع؟ "), normQuestion("متى الاجتماع؟"));
  assert.equal(normQuestion("When is the Meeting?"), normQuestion("when is the meeting?"));
  assert.notEqual(normQuestion("متى الاجتماع؟"), normQuestion("متى الاجتماع القادم؟"));
});

test("sameRetrieval: identical ids in identical order; empty never matches", () => {
  const cur = [{ type: "version", id: "a" }, { type: "chunk", id: "b" }];
  assert.equal(sameRetrieval([{ type: "version", id: "a" }, { type: "chunk", id: "b" }], cur), true);
  assert.equal(sameRetrieval([{ type: "chunk", id: "b" }, { type: "version", id: "a" }], cur), false, "order");
  assert.equal(sameRetrieval([{ type: "version", id: "a" }], cur), false, "new evidence");
  assert.equal(sameRetrieval([{ type: "version", id: "a" }, { type: "version", id: "b" }], cur), false, "type");
  assert.equal(sameRetrieval([], []), false);
  assert.equal(sameRetrieval(null, cur), false);
});

test("sameAsOf: present vs time travel never mix; equal instants match whatever the format", () => {
  assert.equal(sameAsOf({ as_of_sys: null, as_of_valid: null }, {}), true);
  assert.equal(sameAsOf({ as_of_sys: null, as_of_valid: null }, { sys: "2026-01-01T00:00:00Z" }), false);
  assert.equal(sameAsOf({ as_of_sys: "2026-01-01T00:00:00+00:00", as_of_valid: null }, { sys: "2026-01-01T00:00:00.000Z" }), true);
  assert.equal(sameAsOf({ as_of_sys: null, as_of_valid: "2026-01-01T00:00:00Z" }, { sys: "2026-01-01T00:00:00Z" }), false, "valid vs recorded");
});

test("reusableClaims: only complete, support-checked answers are reused", () => {
  const fact = { kind: "fact", proposedKind: "fact", text: "x", citations: [ok], support: "supports" };
  const missing = { kind: "missing", proposedKind: "missing", text: "y", citations: [] };
  assert.deepEqual(reusableClaims([fact, missing]), [fact, missing]);
  assert.equal(reusableClaims([{ ...fact, support: "unchecked" }]), null, "support check had failed");
  assert.equal(reusableClaims([{ ...fact, support: undefined }]), null);
  assert.equal(reusableClaims([{ ...fact, citations: [{ ...ok, ok: false }], support: undefined }])?.length, 1, "no valid citation → nothing to check");
  assert.equal(reusableClaims([]), null);
  assert.equal(reusableClaims(null), null);
  assert.equal(reusableClaims([{ kind: "fact" }]), null, "malformed");
});

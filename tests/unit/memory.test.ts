import { test } from "node:test";
import assert from "node:assert/strict";
import { createMemorySchema, recordChangeSchema, linkSchema, asOfSchema } from "../../lib/memory/schemas.ts";
import { classifyDbError } from "../../lib/memory/errors.ts";

const id = "6f1c3b5e-8d2a-4c1e-9b7a-1234567890ab";
const id2 = "7a2d4c6f-9e3b-4d2f-8c8b-0987654321cd";

test("create: trims, defaults epistemic, converts dates to UTC instants", () => {
  const r = createMemorySchema.parse({ kind: "project", title: "  Graduation project ", content: "Supabase", validFrom: "2026-09-01" });
  assert.equal(r.title, "Graduation project");
  assert.equal(r.epistemic, "fact");
  assert.equal(r.validFrom, "2026-09-01T00:00:00.000Z");
  assert.equal(r.validTo, undefined);
});

test("create: rejects empty content, unknown kind, oversize title, inverted period", () => {
  assert.equal(createMemorySchema.safeParse({ kind: "project", title: "x", content: "   " }).success, false);
  assert.equal(createMemorySchema.safeParse({ kind: "hack", title: "x", content: "y" }).success, false);
  assert.equal(createMemorySchema.safeParse({ kind: "idea", title: "x".repeat(301), content: "y" }).success, false);
  assert.equal(createMemorySchema.safeParse({ kind: "idea", title: "x", content: "y", validFrom: "2026-09-02", validTo: "2026-09-01" }).success, false);
  assert.equal(createMemorySchema.safeParse({ kind: "idea", title: "x", content: "y", validFrom: "2026-02-30" }).success, false);
});

test("create: empty optional fields from forms are treated as absent", () => {
  const r = createMemorySchema.parse({ kind: "idea", title: "x", content: "y", validFrom: "", validTo: "", reason: "" });
  assert.equal(r.validFrom, undefined);
  assert.equal(r.reason, undefined);
});

test("change: every change needs a reason; update/correct need title+content; retract does not", () => {
  const base = { memoryId: id, validFrom: "2026-09-01", reason: "Moved to Supabase" };
  assert.equal(recordChangeSchema.safeParse({ ...base, changeType: "update", title: "t", content: "c" }).success, true);
  assert.equal(recordChangeSchema.safeParse({ ...base, changeType: "update", title: "t" }).success, false);
  assert.equal(recordChangeSchema.safeParse({ ...base, changeType: "retract" }).success, true);
  assert.equal(recordChangeSchema.safeParse({ ...base, reason: "", changeType: "retract" }).success, false);
  assert.equal(recordChangeSchema.safeParse({ ...base, changeType: "carry", title: "t", content: "c" }).success, false, "carry is system-only");
  assert.equal(recordChangeSchema.safeParse({ ...base, memoryId: "not-a-uuid", changeType: "retract" }).success, false);
});

test("change: expected version is coerced from form text", () => {
  const r = recordChangeSchema.parse({ memoryId: id, changeType: "correct", title: "t", content: "c", reason: "typo", validFrom: "2026-01-01", expectedVersion: "3" });
  assert.equal(r.expectedVersion, 3);
});

test("link: reason required, no self-links, merged_into reserved for the system", () => {
  assert.equal(linkSchema.safeParse({ from: id, to: id2, relation: "depends_on", reason: "needs it" }).success, true);
  assert.equal(linkSchema.safeParse({ from: id, to: id, relation: "depends_on", reason: "x" }).success, false);
  assert.equal(linkSchema.safeParse({ from: id, to: id2, relation: "depends_on", reason: " " }).success, false);
  assert.equal(linkSchema.safeParse({ from: id, to: id2, relation: "merged_into", reason: "x" }).success, false);
});

test("as-of: invalid URL values are dropped, not trusted", () => {
  assert.deepEqual(asOfSchema.parse({ sys: "garbage", valid: "2026-09-01" }), { sys: undefined, valid: "2026-09-01T00:00:00.000Z" });
});

test("db error mapping", () => {
  assert.equal(classifyDbError({ code: "P0002" }), "not_found");
  assert.equal(classifyDbError({ code: "23503" }), "not_found", "uniform not-found for cross-owner FKs (no existence oracle)");
  assert.equal(classifyDbError({ code: "40001" }), "stale");
  assert.equal(classifyDbError({ code: "23P01" }), "overlap");
  assert.equal(classifyDbError({ code: "42501", message: "not authenticated" }), "unauthenticated");
  assert.equal(classifyDbError({ code: "42501", message: "memory_versions are append-only" }), "forbidden");
  assert.equal(classifyDbError({ code: "XX000" }), "unknown");
  assert.equal(classifyDbError(null), "unknown");
});

test("dates: impossible calendar dates are rejected, offsets accepted", () => {
  const ok = (v: string) => createMemorySchema.safeParse({ kind: "idea", title: "x", content: "y", validFrom: v }).success;
  assert.equal(ok("2026-02-30"), false);
  assert.equal(ok("2026-13-01"), false);
  assert.equal(ok("2024-02-29"), true);
  assert.equal(ok("2026-09-01T10:00:00Z"), true);
  assert.equal(ok("2026-09-01T23:30:00+03:00"), true);
  assert.equal(ok("2026-09-01T25:00:00Z"), false);
});

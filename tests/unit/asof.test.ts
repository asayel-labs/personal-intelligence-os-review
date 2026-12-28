import { test } from "node:test";
import assert from "node:assert/strict";
import { parseTimeTravel, timeTravelQuery } from "../../lib/memory/asof.ts";

test("recorded mode pins both axes to the end of the chosen day", () => {
  const tt = parseTimeTravel({ mode: "recorded", at: "2026-09-01" });
  assert.deepEqual(tt.asOf, { sys: "2026-09-01T23:59:59.999Z", valid: "2026-09-01T23:59:59.999Z" });
});

test("valid mode keeps system time at now and moves only valid time", () => {
  const tt = parseTimeTravel({ mode: "valid", at: "2026-09-01" });
  assert.deepEqual(tt.asOf, { valid: "2026-09-01T23:59:59.999Z" });
});

test("missing or invalid dates mean now; unknown modes fall back to recorded", () => {
  assert.deepEqual(parseTimeTravel({}).asOf, {});
  assert.deepEqual(parseTimeTravel({ at: "2026-02-30" }).asOf, {});
  assert.deepEqual(parseTimeTravel({ at: "yesterday" }).asOf, {});
  assert.equal(parseTimeTravel({ mode: "weird", at: "2026-09-01" }).mode, "recorded");
  assert.deepEqual(parseTimeTravel({ at: ["2026-09-01", "2026-09-02"] }).asOf, {});
});

test("query round trip", () => {
  assert.equal(timeTravelQuery({ mode: "valid", at: "2026-09-01" }), "?mode=valid&at=2026-09-01");
  assert.equal(timeTravelQuery({ mode: "recorded", at: null }), "");
});

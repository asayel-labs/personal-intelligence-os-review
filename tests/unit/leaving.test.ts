// Disconnecting a Google service: what is deleted, what returns to the owner's words, what stays.
import { test } from "node:test";
import assert from "node:assert/strict";
import { leaving, type Held } from "../../lib/connectors/leaving.ts";

let n = 0;
const v = (o: Partial<Held>): Held => ({ id: `v${++n}`, memoryId: "m", no: n, title: "t", content: "c", epistemic: "fact", validFrom: "2026-01-01", validTo: null, current: false, retracted: false, redacted: false, theirs: true, ...o });

test("known only through the service: gone, with every version", () => {
  const [x] = leaving([v({ id: "a" }), v({ id: "b", current: true, content: "new" })]);
  assert.equal(x.what, "gone");
  assert.deepEqual(x.erase, ["a", "b"]);
  assert.deepEqual([x.restate.length, x.keep.map((k) => k.content)], [0, ["new"]]);
});

test("the owner's, then changed by the service: back to the owner's last wording, for the same period", () => {
  const [x] = leaving([v({ theirs: false, content: "old" }), v({ theirs: false, content: "mine", current: true, validTo: "2026-05-01" }), v({ id: "g", content: "theirs", current: true, validFrom: "2026-05-01" })]);
  assert.equal(x.what, "back");
  assert.deepEqual(x.erase, ["g"]);
  assert.deepEqual(x.restate.map((r) => [r.content, r.validFrom, r.validTo]), [["mine", "2026-05-01", null]]);
});

test("reworded by the owner since: stays, only the service's words go", () => {
  const [x] = leaving([v({ id: "g" }), v({ theirs: false, current: true, content: "mine" })]);
  assert.deepEqual([x.what, x.erase, x.restate], ["stays", ["g"], []]);
});

test("nothing to do for the owner's own items, or for words removed already", () => {
  assert.deepEqual(leaving([v({ theirs: false, current: true })]), []);
  assert.deepEqual(leaving([v({ redacted: true, title: null, content: null })]), []);
});

test("an item that the service ended keeps no wording to restate", () => {
  const [x] = leaving([v({}), v({ current: true, retracted: true, title: null, content: null })]);
  assert.deepEqual([x.what, x.keep.length, x.title], ["gone", 0, ""]);
});

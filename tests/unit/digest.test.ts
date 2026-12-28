// The short story of «تحوّلاتي»: what it shows first, and that shortening never drops an event.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { digest, importDays, strongest } from "../../lib/evolution/digest.ts";
import { buildChapters, buildEvents } from "../../lib/evolution/model.ts";
import { replay, type Fixture } from "../../lib/evolution/replay.ts";

for (const file of ["evolution", "evolution-hard"]) {
  const input = replay(JSON.parse(readFileSync(new URL(`../../eval/sets/v2/${file}.json`, import.meta.url), "utf8")) as Fixture);
  const events = buildEvents(input);
  const chapters = buildChapters(input, events);
  const stages = digest(chapters, events, "ar");

  test(`${file}: every stage is kept whole, with at most three shifts`, () => {
    assert.deepEqual(stages.map((s) => s.chapter), chapters);
    for (const s of stages) {
      assert.ok(s.shifts.length <= 3);
      const ids = new Set(s.chapter.events.map((e) => e.id));
      for (const x of s.shifts) assert.ok(x.events.every((e) => ids.has(e.id)), x.title);
    }
  });

  test(`${file}: a rewording, an open question or a contradiction is never a shift`, () => {
    for (const e of stages.flatMap((s) => s.shifts.flatMap((x) => x.events))) {
      assert.ok(!e.conflicted, e.id);
      if (e.phase === "changed") assert.ok(!e.ambiguous && (e.label === "world_change" || e.label === "status_change"), `${e.id} ${e.label}`);
    }
  });

  test(`${file}: a change shows two different states, and one item has one shift in a stage`, () => {
    const all = stages.flatMap((s) => s.shifts);
    assert.ok(all.some((x) => x.change));
    for (const x of all) if (x.change) assert.ok(x.change.before && x.change.after && x.change.before !== x.change.after);
    for (const s of stages) {
      const ids = s.shifts.map((x) => x.lead.memoryId);
      assert.equal(new Set(ids).size, ids.length);
    }
    assert.ok(strongest(stages)?.change, "the summary names a real change when there is one");
  });

  test(`${file}: the same knowledge tells the same story`, () => assert.deepEqual(digest(chapters, events, "ar"), stages));
}

test("a day on which many items were first written is an import", () => {
  const e = (memoryId: string, knownSince: string) => ({ memoryId, knownSince }) as Parameters<typeof importDays>[0][number];
  assert.deepEqual([...importDays([..."abcde"].map((id) => e(id, "2026-12-03T10:00:00Z")).concat(e("f", "2026-12-09T10:00:00Z")))], ["2026-12-03"]);
});

// The world (/world): the pure geometry and pose rules the scene depends on.
import { test } from "node:test";
import assert from "node:assert/strict";
import { holeRadius, LEN, outerRadius, WALK_Y } from "../../components/world/anatomy.ts";
import { regionOf } from "../../lib/graph/regions.ts";

test("the walkway and a standing figure fit inside the hollow wherever the path runs", () => {
  // The walkway ends at z = -8.5; check every 10 cm from the threshold to there.
  for (let z = LEN * 0.86; z >= -8.5; z -= 0.1) {
    const u = z / LEN;
    assert.ok(holeRadius(-Math.PI / 2, u) > -WALK_Y, `floor clears the walkway at z=${z.toFixed(1)}`);
    assert.ok(holeRadius(Math.PI / 2, u) > 1.75 + WALK_Y + 0.4, `head room at z=${z.toFixed(1)}`);
  }
});

test("the paper ring always has thickness (the hollow never breaks through the cortex)", () => {
  for (let u = -0.97; u <= 0.95; u += 0.05)
    for (let t = 0; t < Math.PI * 2; t += 0.05) assert.ok(outerRadius(t, u) - holeRadius(t, u) >= 0.549);
});

test("near the frontal pole the hollow narrows to a doorway, wide again inside", () => {
  const doorWidth = holeRadius(0, 0.93);
  const insideWidth = holeRadius(0, 0.4);
  assert.ok(doorWidth < 1.0, `doorway half-width ${doorWidth.toFixed(2)} m`);
  assert.ok(insideWidth > 2 * doorWidth, "the interior opens up behind the door");
});

test("the profile carries a temporal lobe: lower under the middle than under the frontal lobe", () => {
  const lowest = (u: number) => Math.min(...Array.from({ length: 360 }, (_, i) => Math.sin((i / 360) * Math.PI * 2) * outerRadius((i / 360) * Math.PI * 2, u)));
  assert.ok(lowest(0.05) < lowest(0.55) - 1, "temporal lobe hangs below the frontal base (the notch under the Sylvian fissure)");
});

test("unknown memory kinds fall back to a region instead of breaking the brain", () => {
  assert.equal(regionOf("some-new-kind"), "ground");
});

/**
 * Label placement for the Living Brain: greedy, deterministic, no overlaps.
 *
 * Every candidate is a label of known size attached to a point. Candidates are tried in priority
 * order; each one takes the first of four slots (below, above, after, before its point) that hits
 * neither an obstacle (node dots, region names) nor a label already placed. A label that fits
 * nowhere is not drawn: its title stays reachable by hover, focus and the index. Pure module:
 * no DOM, loadable by Node's type stripping.
 */
export type Box = { x: number; y: number; w: number; h: number };
export type LabelCandidate = {
  id: string;
  x: number;
  y: number;
  /** Clearance from the point to the label (the dot's radius plus a gap). */
  gap: number;
  w: number;
  h: number;
  /** Higher is placed first. Ties break by id, so the result never depends on input order. */
  priority: number;
  /** Drawn even when it collides (the selection): it still blocks the labels after it. */
  force?: boolean;
};
export type Slot = "below" | "above" | "after" | "before";
export type Placement = { id: string; slot: Slot; box: Box };

const SLOTS: readonly Slot[] = ["below", "above", "after", "before"];

export function overlaps(a: Box, b: Box): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

/** The box a label occupies in a slot ("after" = the side text runs toward, given by `dir`). */
export function slotBox(c: LabelCandidate, slot: Slot, dir: 1 | -1 = 1): Box {
  switch (slot) {
    case "below":
      return { x: c.x - c.w / 2, y: c.y + c.gap, w: c.w, h: c.h };
    case "above":
      return { x: c.x - c.w / 2, y: c.y - c.gap - c.h, w: c.w, h: c.h };
    case "after":
      return dir === 1 ? { x: c.x + c.gap, y: c.y - c.h / 2, w: c.w, h: c.h } : { x: c.x - c.gap - c.w, y: c.y - c.h / 2, w: c.w, h: c.h };
    case "before":
      return dir === 1 ? { x: c.x - c.gap - c.w, y: c.y - c.h / 2, w: c.w, h: c.h } : { x: c.x + c.gap, y: c.y - c.h / 2, w: c.w, h: c.h };
  }
}

export function placeLabels(
  candidates: readonly LabelCandidate[],
  obstacles: readonly (Box & { owner?: string })[] = [],
  opts: { dir?: 1 | -1; bounds?: Box } = {},
): Placement[] {
  const dir = opts.dir ?? 1;
  const order = [...candidates].sort((a, b) => b.priority - a.priority || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const placed: Placement[] = [];
  const taken: Box[] = [];
  const inside = (b: Box) => !opts.bounds || (b.x >= opts.bounds.x && b.y >= opts.bounds.y && b.x + b.w <= opts.bounds.x + opts.bounds.w && b.y + b.h <= opts.bounds.y + opts.bounds.h);
  for (const c of order) {
    let chosen: Placement | null = null;
    for (const slot of SLOTS) {
      const box = slotBox(c, slot, dir);
      if (!inside(box)) continue;
      // A label may touch its own dot's obstacle (it sits right next to it), never anyone else's.
      if (obstacles.some((o) => o.owner !== c.id && overlaps(box, o))) continue;
      if (taken.some((t) => overlaps(box, t))) continue;
      chosen = { id: c.id, slot, box };
      break;
    }
    if (!chosen && c.force) chosen = { id: c.id, slot: "below", box: slotBox(c, "below", dir) };
    if (chosen) {
      placed.push(chosen);
      taken.push(chosen.box);
    }
  }
  return placed;
}

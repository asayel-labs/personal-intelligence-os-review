/**
 * Regions of the Living Brain: knowledge kinds grouped by what they are for, each with an
 * anchor inside a sagittal brain outline (unit box, front of the head at x = 0; the view mirrors it
 * for RTL so the front sits at the reading start). Pure data, loadable by Node's type stripping.
 */
export type RegionId = "intent" | "craft" | "ground" | "spark" | "people";
export type Region = { id: RegionId; kinds: readonly string[]; anchor: { x: number; y: number } };

export const REGIONS: readonly Region[] = [
  { id: "intent", kinds: ["goal", "plan", "decision"], anchor: { x: 0.2, y: 0.36 } }, // frontal
  { id: "craft", kinds: ["project", "skill"], anchor: { x: 0.52, y: 0.22 } }, // parietal
  { id: "spark", kinds: ["idea", "interest"], anchor: { x: 0.84, y: 0.36 } }, // occipital
  { id: "ground", kinds: ["fact", "belief", "lesson", "document", "preference"], anchor: { x: 0.48, y: 0.64 } }, // temporal
  { id: "people", kinds: ["person", "memory"], anchor: { x: 0.8, y: 0.8 } }, // cerebellum / memory
];

export function regionOf(kind: string): RegionId {
  return REGIONS.find((r) => r.kinds.includes(kind))?.id ?? "ground";
}

export function anchorOf(kind: string): { x: number; y: number } {
  return (REGIONS.find((r) => r.kinds.includes(kind)) ?? REGIONS[3]).anchor;
}

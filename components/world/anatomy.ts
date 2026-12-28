/**
 * Anatomy of the paper brain: pure numbers, no three.js, so the same profile can be drawn as an SVG
 * engraving on the 2D screens (BrainMark) and built as geometry in the world (brain.ts).
 * Units: metres; a person is 1.75. Front of the brain is +z; u runs −1 (back) … +1 (front).
 */
export const S = 1.5;
/** Half-length of the brain along z. */
export const LEN = 10.5;
/** Height of the walkway (feet) inside the brain. */
export const WALK_Y = -0.95;
export const U_FRONT = 0.95;
export const U_BACK = -0.97;

export const TAU = Math.PI * 2;
export const gauss = (d: number, w: number) => Math.exp(-(d / w) * (d / w));
export const angDist = (a: number, b: number) => {
  const d = Math.abs(((a - b) % TAU) + TAU) % TAU;
  return Math.min(d, TAU - d);
};

type Env = { top: number; bottom: number; half: number; temporal: number };

const smooth = (e0: number, e1: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/** How much of the temporal lobe this section carries: a steep, rounded pole at the front (the
 *  notch under the Sylvian fissure that makes the profile read as a brain), a long taper behind. */
function temporalOf(u: number) {
  return smooth(0.43, 0.27, u) * smooth(-0.66, -0.22, u);
}

function envelope(u: number): Env {
  const s = Math.sqrt(Math.max(0, 1 - u * u));
  const temporal = temporalOf(u);
  // Sagittal profile: a rounded frontal pole, the crown just behind the centre, a lower, tucked
  // occipital lobe. The underside of the frontal lobe stays flat (so the walkway clears it).
  const crown = 1 + 0.08 * gauss(u + 0.15, 0.5) - 0.14 * Math.max(0, -u - 0.42);
  return {
    top: S * 4.3 * Math.pow(s, 0.8) * crown,
    bottom: S * (1.3 + 1.7 * temporal) * Math.pow(s, 0.3),
    half: S * 5.4 * Math.pow(s, 0.6),
    temporal,
  };
}

export function superellipse(theta: number, half: number, top: number, bottom: number, n: number) {
  const c = Math.abs(Math.cos(theta));
  const sn = Math.sin(theta);
  const hv = sn >= 0 ? top : bottom;
  return 1 / Math.pow(Math.pow(c / half, n) + Math.pow(Math.abs(sn) / hv, n), 1 / n);
}

/** Angle (right hemisphere) of the lateral fissure in section u: low at the temporal pole, rising backwards. */
const sylvianAngle = (u: number) => -0.6 + 0.95 * Math.max(0, Math.min(1, (0.36 - u) / 0.85));

/** Outer cortex contour radius at angle theta for section u (−1 back … +1 front). */
export function outerRadius(theta: number, u: number, gyri = 1): number {
  const e = envelope(u);
  let r = superellipse(theta, e.half, e.top, e.bottom, 2.5);
  // Longitudinal fissure: the two hemispheres stay visibly separate along the whole crown.
  r *= 1 - 0.4 * gauss(angDist(theta, Math.PI / 2), 0.055) * smooth(-0.99, -0.85, u) * smooth(0.99, 0.88, u);
  // The gap between the temporal lobes underneath.
  r *= 1 - 0.3 * e.temporal * gauss(angDist(theta, -Math.PI / 2), 0.15);
  // Lateral (Sylvian) fissures: a deep groove on each side, separating temporal from frontal/parietal.
  const sylv = smooth(-0.55, -0.35, u) * smooth(0.42, 0.3, u);
  const sa = sylvianAngle(u);
  r *= 1 - 0.2 * sylv * (gauss(angDist(theta, sa), 0.06) + gauss(angDist(theta, Math.PI - sa), 0.06));
  // Gyri: rounded crests with narrow sulci that meander from section to section.
  const ph = 13 * theta + 1.8 * Math.sin(3 * theta + 2.1 * u) + 4.2 * u + 0.9 * Math.sin(7 * theta - 3 * u);
  r *= 1 - 0.06 * gyri * Math.pow(1 - Math.abs(Math.sin(ph)), 4);
  return r;
}

/** Radius of the hollow (the walkway tunnel) at angle theta for section u. Near the frontal pole the
 *  hollow narrows to a doorway, so from outside the brain reads closed, with one way in. */
export function holeRadius(theta: number, u: number): number {
  const e = envelope(u);
  const inner = superellipse(theta, e.half * 0.74, e.top * 0.58, e.bottom * 0.8, 2.2);
  const door = superellipse(theta, 0.95, 1.75, 1.1, 2.4);
  const k = smooth(0.93, 0.72, u);
  const r = door + (inner - door) * k;
  return Math.min(r, outerRadius(theta, u) - 0.55);
}

/** Lobe of a section along the length (the central sulcus at u 0.12, the parieto-occipital at −0.58). */
export const lobeOf = (u: number) => (u > 0.12 ? "frontal" : u > -0.58 ? "parietal" : "occipital");


/** Cerebellum under the occipital lobe (u ∈ [−0.98, −0.52]); null outside it. */
export function cerebellumAt(u: number) {
  const k = (u + 0.98) / 0.46;
  if (k <= 0 || k >= 1) return null;
  const s = Math.sin(k * Math.PI);
  return { half: S * 3.0 * Math.pow(s, 0.6), h: S * 1.15 * Math.pow(s, 0.7), cy: -S * 2.15 };
}

/** A point of the cerebellum contour (two lobes, fine folia) at angle t in section u. */
export function cerebellumPoint(t: number, u: number): [number, number] | null {
  const c = cerebellumAt(u);
  if (!c) return null;
  let r = superellipse(t, c.half, c.h, c.h * 0.9, 2.3);
  r *= 1 - 0.3 * gauss(angDist(t, Math.PI / 2), 0.09) - 0.18 * gauss(angDist(t, -Math.PI / 2), 0.12);
  r *= 1 - 0.035 * Math.pow(1 - Math.abs(Math.sin(30 * t + 6 * u)), 3);
  return [Math.cos(t) * r, c.cy + Math.sin(t) * r];
}

/** Section positions along the length, back to front. */
export const sectionUs = (count: number) => Array.from({ length: count }, (_, i) => U_BACK + ((U_FRONT - U_BACK) * i) / (count - 1));

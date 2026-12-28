import { cerebellumAt, cerebellumPoint, lobeOf, outerRadius, sectionUs, LEN, TAU } from "./anatomy.ts";

/**
 * The paper brain as an engraving: the same anatomy the 3D world builds, drawn as lateral
 * section outlines in SVG. Server-rendered, no three.js, no script. Colours come from CSS tokens.
 */
const SECTIONS = 22;
const OBLIQUE = 0.12; // how much of each section's width shows: a three-quarter, not a flat, profile
const STEPS = 60; // the gyri are softened (an engraving, not a scan) so few points suffice

function sectionPath(u: number) {
  const x0 = u * LEN;
  let d = "";
  for (let i = 0; i <= STEPS; i++) {
    const t = (i / STEPS) * TAU;
    const r = outerRadius(t, u, 0.3);
    const x = x0 + OBLIQUE * r * Math.cos(t);
    const y = -r * Math.sin(t);
    d += `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`;
  }
  return d + "Z";
}

function cerebellumPath(u: number) {
  const x0 = u * LEN;
  let d = "";
  for (let i = 0; i <= STEPS; i++) {
    const [px, py] = cerebellumPoint((i / STEPS) * TAU, u)!;
    d += `${i ? "L" : "M"}${(x0 + OBLIQUE * px).toFixed(1)} ${(-py).toFixed(1)}`;
  }
  return d + "Z";
}

const us = sectionUs(SECTIONS);
const borders = new Set([0.12, -0.58].map((target) => us.reduce((best, u, i) => (Math.abs(u - target) < Math.abs(us[best] - target) ? i : best), 0)));
const CORTEX = us.map((u, i) => ({ d: sectionPath(u), lobe: lobeOf(u), border: borders.has(i) }));
const CEREBELLUM = us.filter((u) => cerebellumAt(u)).map(cerebellumPath);

export function BrainMark({ className, label }: { className?: string; label?: string }) {
  return (
    <svg
      className={`brain-mark${className ? ` ${className}` : ""}`}
      viewBox="-12.4 -7.6 24.4 13.8"
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      focusable="false"
    >
      <g className="brain-mark-cb">
        {CEREBELLUM.map((d, i) => (
          <path key={i} d={d} pathLength={1} style={{ ["--i" as string]: i }} />
        ))}
      </g>
      <g className="brain-mark-cx">
        {CORTEX.map((s, i) => (
          <path key={i} d={s.d} pathLength={1} data-lobe={s.lobe} data-border={s.border ? "" : undefined} style={{ ["--i" as string]: i }} />
        ))}
      </g>
    </svg>
  );
}

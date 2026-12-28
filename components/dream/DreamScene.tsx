import { useId, type CSSProperties } from "react";
import { buildScene, SCENE, type ScenePoint, type SceneRun, type SceneTone } from "@/lib/dream/scene";

/**
 * The night weave: the memories a Dream run touched, on one ring, with the threads it found.
 * Bound to the run, not decorative (see lib/dream/scene.ts): a dashed brass thread is a proposal
 * still waiting for the person, a solid blue one was approved by them, a thin rose line is a flagged
 * conflict; stale decisions and gaps are points without threads. The readable lists stay below the
 * scene — this is their map. Pure SVG. The night around it is atmosphere only: a soft pool of
 * light, drifting mist, orbits at three depths and sheets that float a little. A proposed thread
 * keeps a slow forward flow (still forming, waiting for the person); an approved one is settled and
 * glows; the "breathing" while a step runs is CSS on the runner's stage. Reduced motion: all still.
 */
export type SceneLabels = {
  label: string;
  summary: string;
  empty: string;
  noThreads: string;
  proposed: string;
  approved: string;
  conflict: string;
  merge: string;
  stale: string;
  gap: string;
};

const fill = (s: string, v: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k) => String(v[k] ?? ""));
const TONES: SceneTone[] = ["proposed", "approved", "conflict"];

/** The night's air and depth: a soft moonlit pool, two drifting mists and three orbits at three depths. */
function Night({ w, h, rx, ry, id }: { w: number; h: number; rx: number; ry: number; id: string }) {
  return (
    <g aria-hidden="true">
      <defs>
        <radialGradient id={`${id}-pool`} cx="0.5" cy="0.45" r="0.5">
          <stop offset="0" className="dr-pool-in" />
          <stop offset="0.6" className="dr-pool-mid" />
          <stop offset="1" className="dr-pool-out" />
        </radialGradient>
        <radialGradient id={`${id}-mist`} cx="0.5" cy="0.5" r="0.5">
          <stop offset="0" className="dr-mist-in" />
          <stop offset="1" className="dr-mist-out" />
        </radialGradient>
      </defs>
      <rect x={0} y={0} width={w} height={h} fill={`url(#${id}-pool)`} />
      <g className="dr-drift" data-d="a">
        <ellipse cx={w * 0.36} cy={h * 0.36} rx={w * 0.26} ry={h * 0.3} fill={`url(#${id}-mist)`} className="dr-mist" data-tone="brass" />
      </g>
      <g className="dr-drift" data-d="b">
        <ellipse cx={w * 0.66} cy={h * 0.62} rx={w * 0.3} ry={h * 0.32} fill={`url(#${id}-mist)`} className="dr-mist" data-tone="signal" />
      </g>
      <g className="dr-drift" data-d="c">
        <ellipse className="dr-orbit dr-orbit-far" cx={w / 2} cy={h / 2 - 10} rx={rx * 1.14} ry={ry * 1.26} />
      </g>
      <ellipse className="dr-orbit" cx={w / 2} cy={h / 2} rx={rx} ry={ry} />
      <g className="dr-drift" data-d="a">
        <ellipse className="dr-orbit dr-orbit-near" cx={w / 2} cy={h / 2 + 6} rx={rx * 0.6} ry={ry * 0.52} />
      </g>
    </g>
  );
}

/** A small sheet of paper resting on the orbit, with its soft shadow; it floats a little. */
function Sheet({ p, i, label }: { p: ScenePoint; i: number; label: string }) {
  const tilt = ((i * 47) % 17) - 8;
  return (
    <g transform={`translate(${p.x} ${p.y})`}>
      <ellipse className="dr-sheet-shadow" cx="0" cy="17" rx="11" ry="2.6" />
      <g className="dr-float" style={{ "--i": i } as CSSProperties}>
        <g className="dr-sheet-body">
          <rect className="dr-point" data-mark={p.mark} x="-7.5" y="-10" width="15" height="20" rx="1.2" transform={`rotate(${tilt})`}>
            <title>{label}</title>
          </rect>
        </g>
      </g>
    </g>
  );
}

export function DreamScene({ run, rtl, labels: L }: { run: SceneRun; rtl: boolean; labels: SceneLabels }) {
  const { points, threads, counts } = buildScene(run, rtl);
  const { w, h, rx, ry } = SCENE;
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const night = <Night w={w} h={h} rx={rx} ry={ry} id={id} />;

  if (points.length === 0) {
    return (
      <figure className="dr-scene" data-empty="1">
        <svg viewBox={`0 0 ${w} ${h}`} role="img" aria-label={L.empty} preserveAspectRatio="xMidYMid meet">
          {night}
        </svg>
        <figcaption className="dr-scene-cap">{L.empty}</figcaption>
      </figure>
    );
  }

  const summary = threads.length ? fill(L.summary, { p: counts.proposed, a: counts.approved, c: counts.conflict }) : L.noThreads;
  const keys = [...TONES, "stale", "gap"] as const;
  return (
    <figure className="dr-scene">
      <svg viewBox={`0 0 ${w} ${h}`} role="img" aria-label={`${L.label}: ${summary}`} preserveAspectRatio="xMidYMid meet">
        {night}
        <g className="dr-glows" aria-hidden="true">
          {threads.map((t) => (t.tone === "conflict" ? null : <path key={t.id} className="dr-glow" data-tone={t.tone} d={t.d} />))}
        </g>
        <g className="dr-threads">
          {threads.map((t) => (
            <path key={t.id} className="dr-thread" data-tone={t.tone} data-merge={t.merge ? "1" : undefined} d={t.d}>
              <title>{`${t.a.title} ${t.merge ? `· ${L.merge} ·` : "↔"} ${t.b.title} — ${L[t.tone]}`}</title>
            </path>
          ))}
        </g>
        <g className="dr-points">
          {points.map((p, i) => (
            <Sheet key={p.id} p={p} i={i} label={p.mark ? `${p.title} — ${L[p.mark]}` : p.title} />
          ))}
        </g>
      </svg>
      <figcaption className="dr-scene-cap">
        {!threads.length && <span>{L.noThreads}</span>}
        {keys.map((k) =>
          counts[k] ? (
            <span key={k} className="dr-key" data-tone={k}>
              {L[k]} <span className="latin">{counts[k]}</span>
            </span>
          ) : null,
        )}
      </figcaption>
    </figure>
  );
}

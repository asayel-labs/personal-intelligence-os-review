"use client";

import { useMemo, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import type { GraphEdge } from "@/lib/graph/model";
import { labelOf, type BrainLabels, type BrainNode } from "./types";

const LABEL_MAX = 26;
const ALWAYS_LABEL_UNDER = 16;
const TOP_LABELS = 10;

const REASON_MAX = 40;

const shorten = (s: string, max = LABEL_MAX) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);
const radius = (degree: number) => 5 + Math.min(degree, 5) * 0.8;

/**
 * Optional staged reveal (onboarding "watch the brain form"): position 0 is shown at once, 1… one
 * after another. Only data attributes and a CSS variable are set here; timing lives in CSS, so
 * reduced motion shows the final layout.
 */
export type GraphReveal = { nodes: Record<string, number>; edges: Record<string, number>; newest: string | null };

/**
 * SVG rendering of the precomputed layout. No physics runs in the browser: positions come from
 * lib/graph/layout (deterministic, server-side), so reduced motion needs nothing beyond CSS
 * (the fade-in is disabled there). In RTL the drawing is mirrored so it reads with the page.
 *
 * Keyboard: the graph is one tab stop (roving tabindex). Arrow keys move between nodes in the
 * same order as the node list, Home/End jump, Enter/Space select, Escape clears.
 */
export function BrainGraph({
  nodes,
  edges,
  width,
  height,
  selected,
  onSelect,
  mirror,
  labels: L,
  reveal,
  showReasons = false,
}: {
  nodes: BrainNode[];
  edges: GraphEdge[];
  width: number;
  height: number;
  selected: string | null;
  onSelect: (id: string | null) => void;
  mirror: boolean;
  labels: BrainLabels;
  reveal?: GraphReveal;
  /** Label every edge with its relation and (shortened) reason, not only the selected node's. */
  showReasons?: boolean;
}) {
  const [active, setActive] = useState<string | null>(null);
  const refs = useRef(new Map<string, SVGGElement>());
  const X = (x: number) => (mirror ? width - x : x);
  const pos = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);

  const neighbours = useMemo(() => {
    const s = new Set<string>();
    if (!selected) return s;
    for (const e of edges) {
      if (e.from === selected) s.add(e.to);
      else if (e.to === selected) s.add(e.from);
    }
    return s;
  }, [edges, selected]);
  const prominent = useMemo(
    () => new Set([...nodes].sort((a, b) => b.degree - a.degree || (a.id < b.id ? -1 : 1)).slice(0, TOP_LABELS).map((n) => n.id)),
    [nodes],
  );

  const focusId = active && pos.has(active) ? active : selected && pos.has(selected) ? selected : (nodes[0]?.id ?? null);

  function move(e: KeyboardEvent<SVGGElement>, id: string) {
    const i = nodes.findIndex((n) => n.id === id);
    const forward = mirror ? "ArrowLeft" : "ArrowRight";
    const back = mirror ? "ArrowRight" : "ArrowLeft";
    let next: number | null = null;
    if (e.key === "ArrowDown" || e.key === forward) next = Math.min(i + 1, nodes.length - 1);
    else if (e.key === "ArrowUp" || e.key === back) next = Math.max(i - 1, 0);
    else if (e.key === "Home") next = 0;
    else if (e.key === "End") next = nodes.length - 1;
    else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onSelect(id === selected ? null : id);
      return;
    } else if (e.key === "Escape" && selected) {
      e.preventDefault();
      onSelect(null);
      return;
    }
    if (next === null) return;
    e.preventDefault();
    const target = nodes[next].id;
    setActive(target);
    refs.current.get(target)?.focus();
  }

  return (
    <figure className="brain-figure">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="brain-svg"
        role="group"
        aria-label={L.graphLabel}
        aria-describedby="brain-graph-help"
        preserveAspectRatio="xMidYMid meet"
      >
        <defs>
          {["user", "extracted", "inferred", "contradicts"].map((c) => (
            <marker
              key={c}
              id={`brain-arrow-${c}`}
              viewBox="0 0 10 10"
              refX="5"
              refY="5"
              markerWidth="9"
              markerHeight="9"
              markerUnits="userSpaceOnUse"
              orient="auto"
            >
              <path d="M1 1.5 L8.5 5 L1 8.5" className="brain-arrow" data-c={c} />
            </marker>
          ))}
        </defs>
        <g aria-hidden="true">
          {edges.map((e) => {
            const a = pos.get(e.from);
            const b = pos.get(e.to);
            if (!a || !b) return null;
            const on = selected && (e.from === selected || e.to === selected);
            const x1 = X(a.x);
            const x2 = X(b.x);
            const mx = (x1 + x2) / 2;
            const my = (a.y + b.y) / 2;
            const marker = e.relation === "contradicts" ? "contradicts" : e.classification;
            const order = reveal?.edges[e.id];
            return (
              <g
                key={e.id}
                className="brain-edge-group"
                data-reveal={order}
                style={order !== undefined ? ({ "--reveal": order } as CSSProperties) : undefined}
              >
                <polyline
                  points={`${x1},${a.y} ${mx},${my} ${x2},${b.y}`}
                  className="brain-edge"
                  data-c={e.classification}
                  data-rel={e.relation}
                  data-on={on ? "1" : selected ? "dim" : "0"}
                  markerMid={`url(#brain-arrow-${marker})`}
                />
                {(on || showReasons) && (
                  <text x={mx} y={my - 8} textAnchor="middle" className="brain-edge-label">
                    {labelOf(L.relation, e.relation)}
                  </text>
                )}
                {showReasons && e.reason && (
                  <text x={mx} y={my + 18} textAnchor="middle" className="brain-edge-label brain-edge-reason">
                    {shorten(e.reason, REASON_MAX)}
                  </text>
                )}
              </g>
            );
          })}
        </g>
        {nodes.map((n, i) => {
          const isSel = n.id === selected;
          const quiet = nodes.length > ALWAYS_LABEL_UNDER && !isSel && !neighbours.has(n.id) && !prominent.has(n.id);
          const r = radius(n.degree);
          return (
            <g
              key={n.id}
              ref={(el) => {
                if (el) refs.current.set(n.id, el);
                else refs.current.delete(n.id);
              }}
              className="brain-node"
              data-kind={n.kind}
              data-on={isSel ? "1" : selected && !neighbours.has(n.id) ? "dim" : "0"}
              data-quiet={quiet ? "1" : "0"}
              data-reveal={reveal?.nodes[n.id]}
              data-newest={reveal && reveal.newest === n.id ? "1" : undefined}
              transform={`translate(${X(n.x)} ${n.y})`}
              style={{ "--i": Math.min(i, 60), "--reveal": reveal?.nodes[n.id] ?? 0 } as CSSProperties}
              tabIndex={n.id === focusId ? 0 : -1}
              role="button"
              aria-pressed={isSel}
              aria-label={`${n.title} — ${labelOf(L.kind, n.kind)}`}
              onClick={() => onSelect(isSel ? null : n.id)}
              onFocus={() => setActive(n.id)}
              onKeyDown={(e) => move(e, n.id)}
            >
              <circle r="22" className="brain-hit" />
              <circle r={r} className="brain-dot" />
              <text y={r + 17} textAnchor="middle" className="brain-label">
                {shorten(n.title)}
              </text>
            </g>
          );
        })}
      </svg>
      <figcaption className="brain-caption">
        <p id="brain-graph-help" className="field-hint">
          {L.graphHelp}
        </p>
        <ul className="brain-legend" aria-label={L.legend}>
          {(["user", "extracted", "inferred"] as const).map((c) => (
            <li key={c}>
              <svg viewBox="0 0 28 8" aria-hidden="true">
                <line x1="1" y1="4" x2="27" y2="4" className="brain-edge" data-c={c} />
              </svg>
              {L.classification[c]}
            </li>
          ))}
          <li>
            <svg viewBox="0 0 28 8" aria-hidden="true">
              <line x1="1" y1="4" x2="27" y2="4" className="brain-edge" data-rel="contradicts" />
            </svg>
            {labelOf(L.relation, "contradicts")}
          </li>
        </ul>
      </figcaption>
    </figure>
  );
}

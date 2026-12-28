"use client";

import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent as ReactPointerEvent } from "react";
import { IconButton } from "@/components/ui/Button";
import { easeOut, prefersReducedMotion } from "@/components/mind/director";
import { placeLabels, type Box, type LabelCandidate } from "@/lib/graph/labels";
import type { GraphEdge } from "@/lib/graph/model";
import type { RegionId } from "@/lib/graph/regions";
import { labelOf, type BrainLabels, type BrainNode } from "./types";

type View = { x: number; y: number; w: number; h: number };
type Tip = { edge: GraphEdge; x: number; y: number };

/*
 * A sagittal outline of the brain in the unit box, front of the head at x = 0 (mirrored in RTL, so
 * the front sits at the reading start). The sulci are the region borders of lib/graph/regions:
 * central sulcus (intent | craft), parieto-occipital (craft | spark), lateral fissure (above | ground),
 * tentorium (cerebrum | cerebellum = people). Drawn as hairlines; it orients, it does not decorate.
 */
const OUTLINE =
  "M .06 .52 C .02 .30 .16 .06 .42 .04 C .66 .01 .92 .14 .97 .40 C .99 .52 .95 .62 .90 .66 C .98 .74 .94 .92 .80 .94 C .70 .95 .64 .90 .63 .84 C .56 .86 .50 .82 .44 .80 C .30 .80 .16 .74 .10 .66 C .07 .61 .06 .56 .06 .52 Z";
const SULCI = [
  "M .40 .05 C .37 .20 .38 .34 .34 .50",
  "M .70 .08 C .68 .18 .70 .30 .66 .46",
  "M .20 .56 C .34 .50 .50 .50 .66 .46",
  "M .63 .84 C .72 .74 .84 .68 .90 .66",
  "M .61 .87 C .60 .93 .59 .97 .58 1.0",
];
/** The brainstem below the junction of the temporal lobe and the cerebellum (unit box, LTR). */
const STEM = "M .56 .845 C .57 .90 .565 .95 .55 1.0 L .62 1.0 C .615 .95 .62 .90 .635 .845 Z";

/**
 * Cortical folds: short meandering hairlines clipped to the outline, running around each lobe as
 * gyri do, and in parallel arcs across the cerebellum (folia). Generated once, deterministically
 * (seeded), in the unit box. Texture only: drawn faint and behind everything, never mistaken for a link.
 */
const FOLDS: string = (() => {
  let seed = 7;
  const rnd = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const f = (v: number) => v.toFixed(3);
  const out: string[] = [];
  // Cerebrum: a jittered grid; each fold bends around the centre of the hemisphere.
  for (let gy = 0.08; gy < 0.84; gy += 0.055) {
    for (let gx = 0.08; gx < 0.98; gx += 0.06) {
      if (gx > 0.62 && gy > 0.64) continue; // the cerebellum has its own folia
      const x0 = gx + (rnd() - 0.5) * 0.04;
      const y0 = gy + (rnd() - 0.5) * 0.035;
      let a = Math.atan2(y0 - 0.44, x0 - 0.52) + Math.PI / 2 + (rnd() - 0.5) * 0.9;
      let x = x0;
      let y = y0;
      let d = `M${f(x)} ${f(y)}`;
      const segs = 2 + Math.floor(rnd() * 2);
      for (let k = 0; k < segs; k++) {
        const len = 0.028 + rnd() * 0.02;
        const bend = (k % 2 ? 1 : -1) * (0.5 + rnd() * 0.5);
        const nx = x + Math.cos(a) * len;
        const ny = y + Math.sin(a) * len;
        const cx = (x + nx) / 2 + Math.cos(a + Math.PI / 2) * len * 0.45 * bend;
        const cy = (y + ny) / 2 + Math.sin(a + Math.PI / 2) * len * 0.45 * bend;
        d += ` Q${f(cx)} ${f(cy)} ${f(nx)} ${f(ny)}`;
        x = nx;
        y = ny;
        a += (rnd() - 0.5) * 0.8;
      }
      out.push(d);
    }
  }
  // Cerebellum: folia, gently curved parallel arcs.
  for (let y = 0.7; y < 0.94; y += 0.028) {
    const w = 0.9 - (y - 0.7) * 0.7;
    out.push(`M${f(0.64 + (0.9 - w) * 0.4)} ${f(y)} Q${f(0.78)} ${f(y - 0.03 - rnd() * 0.012)} ${f(w + 0.04)} ${f(y + 0.012)}`);
  }
  return out.join(" ");
})();

/** Region names sit outside the outline, next to their lobe (unit box, LTR). */
const REGION_LABELS: readonly { id: RegionId; x: number; y: number }[] = [
  { id: "intent", x: 0.08, y: 0.1 },
  { id: "craft", x: 0.54, y: -0.02 },
  { id: "spark", x: 0.95, y: 0.16 },
  { id: "ground", x: 0.27, y: 0.86 },
  { id: "people", x: 0.8, y: 1.0 },
];
/** Everything the default view must show, in box units (outline + region names). */
const CONTENT = { x: -0.04, y: -0.09, w: 1.08, h: 1.15 };

const LABEL_MAX = 26;
const LABEL_PX = 14; // + --label-boost, read from the probe
const MIN_ZOOM = 6; // the view can shrink to 1/6 of the whole
const MOVE_PX = 4; // pointer travel that turns a press into a drag

const shorten = (s: string, max = LABEL_MAX) => (s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s);
const radius = (degree: number) => 5 + Math.min(degree, 5) * 0.8;
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

type Font = { font: string; px: number };
function fontOf(el: HTMLElement | null): Font {
  if (!el) return { font: "", px: LABEL_PX };
  const cs = getComputedStyle(el);
  return { font: `${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`, px: parseFloat(cs.fontSize) || LABEL_PX };
}
const widths = new Map<string, number>();
let canvas: CanvasRenderingContext2D | null | undefined;
/** Rendered width (CSS px) of a label; cached per font and text. */
function textWidth(text: string, f: Font): number {
  const key = `${f.font}|${text}`;
  let w = widths.get(key);
  if (w === undefined) {
    if (canvas === undefined) canvas = document.createElement("canvas").getContext("2d");
    if (canvas && f.font) {
      canvas.font = f.font;
      w = canvas.measureText(text).width;
    } else w = text.length * f.px * 0.62;
    if (widths.size > 4000) widths.clear();
    widths.set(key, w);
  }
  return w;
}

/** The whole drawing at a given aspect ratio (no letterboxing: the view always matches the stage). */
function baseView(width: number, height: number, aspect: number): View {
  const c = { x: CONTENT.x * width, y: CONTENT.y * height, w: CONTENT.w * width, h: CONTENT.h * height };
  if (aspect > c.w / c.h) {
    const w = c.h * aspect;
    return { x: c.x - (w - c.w) / 2, y: c.y, w, h: c.h };
  }
  const h = c.w / aspect;
  return { x: c.x, y: c.y - (h - c.h) / 2, w: c.w, h };
}

/**
 * The Living Brain as a full-bleed map: the server-computed layout (lib/graph/layout, anchored by
 * region) drawn inside a brain outline, with zoom (wheel, pinch, buttons, + / − / 0), pan (drag),
 * focus + context on selection, edge reasons on hover, and labels that never overlap
 * (lib/graph/labels). Dots and type keep their screen size at every zoom. No physics in the browser.
 *
 * Keyboard: the graph is one tab stop (roving tabindex); arrows move between nodes in index order,
 * Home/End jump, Enter/Space select, Escape clears; + / − / 0 zoom.
 */
export function BrainMap({
  nodes,
  edges,
  width,
  height,
  selected,
  onSelect,
  mirror,
  labels: L,
}: {
  nodes: BrainNode[];
  edges: GraphEdge[];
  width: number;
  height: number;
  selected: string | null;
  onSelect: (id: string | null) => void;
  mirror: boolean;
  labels: BrainLabels;
}) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, "");
  const svg = useRef<SVGSVGElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const probe = useRef<HTMLSpanElement>(null);
  const probeRegion = useRef<HTMLSpanElement>(null);
  const refs = useRef(new Map<string, SVGGElement>());
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  /** Controls laid over the stage (panel button, legend, zoom), in px from the stage's top-left. */
  const [overlays, setOverlays] = useState<Box[]>([]);
  const [view, setView] = useState<View | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const [hover, setHover] = useState<string | null>(null);
  const [tip, setTip] = useState<Tip | null>(null);
  const viewRef = useRef<View | null>(null);
  useLayoutEffect(() => {
    viewRef.current = view;
  }, [view]);
  const anim = useRef<number | null>(null);
  const dragged = useRef(false);

  const X = useCallback((x: number) => (mirror ? width - x : x), [mirror, width]);
  const pos = useMemo(() => new Map(nodes.map((n) => [n.id, n])), [nodes]);
  const base = useMemo(() => (size ? baseView(width, height, size.w / size.h) : null), [size, width, height]);

  // Stage size → aspect of the view. A resize keeps the centre and the zoom level.
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => {
      const w = entry.contentRect.width;
      const h = entry.contentRect.height;
      if (w < 1 || h < 1) return;
      setSize({ w, h });
      const origin = el.getBoundingClientRect();
      const host = el.parentElement ?? el;
      setOverlays(
        [...host.querySelectorAll<HTMLElement>("[data-overlay]")].map((o) => {
          const r = o.getBoundingClientRect();
          return { x: r.left - origin.left, y: r.top - origin.top, w: r.width, h: r.height };
        }),
      );
      setView((v) => {
        const b = baseView(width, height, w / h);
        if (!v) return b;
        const zoom = v.w / baseView(width, height, v.w / v.h).w;
        const nw = b.w * zoom;
        const nh = b.h * zoom;
        return { x: v.x + v.w / 2 - nw / 2, y: v.y + v.h / 2 - nh / 2, w: nw, h: nh };
      });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [width, height]);

  // Label widths are measured with the real font (read from two hidden probes), again once web
  // fonts have arrived.
  const [fonts, setFonts] = useState<{ label: Font; region: Font } | null>(null);
  useEffect(() => {
    let live = true;
    const read = () => live && setFonts({ label: fontOf(probe.current), region: fontOf(probeRegion.current) });
    read();
    document.fonts?.ready.then(read);
    return () => {
      live = false;
    };
  }, []);

  // ── View changes ──────────────────────────────────────────
  const stop = () => {
    if (anim.current !== null) cancelAnimationFrame(anim.current);
    anim.current = null;
  };
  const limit = useCallback(
    (v: View): View => {
      if (!base) return v;
      const w = clamp(v.w, base.w / MIN_ZOOM, base.w * 1.25);
      const h = (v.h / v.w) * w;
      // The centre stays over the drawing.
      const cx = clamp(v.x + v.w / 2, base.x, base.x + base.w);
      const cy = clamp(v.y + v.h / 2, base.y, base.y + base.h);
      return { x: cx - w / 2, y: cy - h / 2, w, h };
    },
    [base],
  );
  const animateTo = useCallback(
    (target: View) => {
      stop();
      const from = viewRef.current;
      const to = limit(target);
      if (!from || prefersReducedMotion()) {
        setView(to);
        return;
      }
      const t0 = performance.now();
      const step = (t: number) => {
        const k = easeOut((t - t0) / 460);
        setView({ x: from.x + (to.x - from.x) * k, y: from.y + (to.y - from.y) * k, w: from.w + (to.w - from.w) * k, h: from.h + (to.h - from.h) * k });
        anim.current = k < 1 ? requestAnimationFrame(step) : null;
      };
      anim.current = requestAnimationFrame(step);
    },
    [limit],
  );
  useEffect(() => stop, []);

  const zoomAt = useCallback(
    (px: number, py: number, factor: number, animate = false) => {
      const v = viewRef.current;
      if (!v || !base) return;
      const w = clamp(v.w * factor, base.w / MIN_ZOOM, base.w * 1.25);
      const f = w / v.w;
      const next = { x: px - (px - v.x) * f, y: py - (py - v.y) * f, w, h: v.h * f };
      if (animate) animateTo(next);
      else {
        stop();
        setView(limit(next));
      }
    },
    [base, animateTo, limit],
  );
  const zoomCentre = (factor: number) => {
    const v = viewRef.current;
    if (v) zoomAt(v.x + v.w / 2, v.y + v.h / 2, factor, true);
  };
  const fit = () => base && animateTo(base);

  /** Client coordinates → drawing coordinates. */
  const toUser = useCallback((cx: number, cy: number) => {
    const ctm = svg.current?.getScreenCTM();
    if (!ctm) return null;
    const p = new DOMPoint(cx, cy).matrixTransform(ctm.inverse());
    return { x: p.x, y: p.y };
  }, []);

  // Wheel zoom (non-passive, so the page does not scroll under the map).
  useEffect(() => {
    const el = svg.current;
    if (!el) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const p = toUser(e.clientX, e.clientY);
      if (!p) return;
      const unit = e.deltaMode === 1 ? 0.05 : e.deltaMode === 2 ? 1 : 0.0016;
      zoomAt(p.x, p.y, Math.exp(clamp(e.deltaY * unit, -0.5, 0.5)));
    };
    el.addEventListener("wheel", onWheel, { passive: false });
    return () => el.removeEventListener("wheel", onWheel);
  }, [toUser, zoomAt]);

  // Drag to pan, two fingers to pinch. Capture starts only once the pointer has moved, so a plain
  // press still reaches the node under it as a click.
  const pointers = useRef(new Map<number, { x: number; y: number }>());
  const gesture = useRef<{ x: number; y: number; view: View; pinch: number | null; moved: boolean } | null>(null);
  const onPointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (e.pointerType === "mouse" && e.button !== 0) return;
    const v = viewRef.current;
    if (!v) return;
    stop();
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const pts = [...pointers.current.values()];
    dragged.current = false;
    if (pts.length === 1) gesture.current = { x: e.clientX, y: e.clientY, view: v, pinch: null, moved: false };
    else if (pts.length === 2) {
      const d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      gesture.current = { x: (pts[0].x + pts[1].x) / 2, y: (pts[0].y + pts[1].y) / 2, view: v, pinch: d, moved: true };
    }
  };
  const onPointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
    if (!pointers.current.has(e.pointerId)) return;
    pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    const g = gesture.current;
    const rect = svg.current?.getBoundingClientRect();
    if (!g || !rect) return;
    const s = g.view.w / rect.width; // drawing units per CSS pixel
    const pts = [...pointers.current.values()];
    if (g.pinch !== null && pts.length >= 2) {
      const d = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      const mx = (pts[0].x + pts[1].x) / 2;
      const my = (pts[0].y + pts[1].y) / 2;
      const f = clamp(g.pinch / Math.max(d, 1), 0.05, 20);
      const px = g.view.x + (g.x - rect.left) * s;
      const py = g.view.y + (g.y - rect.top) * s;
      const w = g.view.w * f;
      const h = g.view.h * f;
      const sx = w / rect.width;
      setView(limit({ x: px - (mx - rect.left) * sx, y: py - (my - rect.top) * sx, w, h }));
      dragged.current = true;
      return;
    }
    const dx = e.clientX - g.x;
    const dy = e.clientY - g.y;
    if (!g.moved && Math.hypot(dx, dy) < MOVE_PX) return;
    if (!g.moved) {
      g.moved = true;
      svg.current?.setPointerCapture(e.pointerId);
      setTip(null);
    }
    dragged.current = true;
    setView(limit({ ...g.view, x: g.view.x - dx * s, y: g.view.y - dy * s }));
  };
  const onPointerEnd = (e: ReactPointerEvent<SVGSVGElement>) => {
    pointers.current.delete(e.pointerId);
    const left = [...pointers.current.values()];
    const v = viewRef.current;
    // Lifting one finger of a pinch continues as a pan from where it is.
    gesture.current = left.length === 1 && v ? { x: left[0].x, y: left[0].y, view: v, pinch: null, moved: true } : null;
  };

  // ── Selection: focus + context ────────────────────────────
  const neighbours = useMemo(() => {
    const s = new Set<string>();
    const centre = selected ?? hover;
    if (!centre) return s;
    for (const e of edges) {
      if (e.from === centre) s.add(e.to);
      else if (e.to === centre) s.add(e.from);
    }
    return s;
  }, [edges, selected, hover]);

  const ready = base !== null;
  // When a node is chosen, bring it and its neighbours into view (only if they are not already).
  useEffect(() => {
    const v = viewRef.current;
    const n = selected ? pos.get(selected) : null;
    if (!v || !base || !n) return;
    const pts = [n, ...edges.filter((e) => e.from === n.id || e.to === n.id).map((e) => pos.get(e.from === n.id ? e.to : e.from))].filter(
      (p): p is BrainNode => !!p,
    );
    const xs = pts.map((p) => X(p.x));
    const ys = pts.map((p) => p.y);
    const b = { x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
    const m = v.w * 0.08;
    const inside = b.x > v.x + m && b.x + b.w < v.x + v.w - m && b.y > v.y + m && b.y + b.h < v.y + v.h - m;
    if (inside) return;
    const pad = base.w * 0.1;
    const aspect = v.w / v.h;
    const w = clamp(Math.max(b.w + 2 * pad, (b.h + 2 * pad) * aspect, base.w * 0.4), base.w / MIN_ZOOM, base.w);
    const h = w / aspect;
    animateTo({ x: b.x + b.w / 2 - w / 2, y: b.y + b.h / 2 - h / 2, w, h });
    // Only a new selection (or the first measured frame) moves the camera, not a re-render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected, ready]);

  // ── Labels: placed in drawing units for the current zoom, never overlapping ──
  const s = view && size ? view.w / size.w : 1;
  const placement = useMemo(() => {
    if (!view || !fonts) return new Map<string, Box>();
    const inView = (x: number, y: number) => x > view.x && x < view.x + view.w && y > view.y && y < view.y + view.h;
    const lh = fonts.label.px * 1.55 * s; // the full em box of Arabic type, not just its x-height
    const obstacles: (Box & { owner?: string })[] = overlays.map((o) => ({ x: view.x + o.x * s, y: view.y + o.y * s, w: o.w * s, h: o.h * s }));
    for (const r of REGION_LABELS) {
      const text = L.regions[r.id];
      const w = (textWidth(text, fonts.region) + 8) * s;
      const h = fonts.region.px * 1.4 * s;
      obstacles.push({ x: X(r.x * width) - w / 2, y: r.y * height - h * 0.75, w, h });
    }
    const cands: LabelCandidate[] = [];
    for (const n of nodes) {
      const x = X(n.x);
      if (!inView(x, n.y)) continue;
      const r = (radius(n.degree) + 2) * s;
      obstacles.push({ x: x - r, y: n.y - r, w: 2 * r, h: 2 * r, owner: n.id });
      const isSel = n.id === selected;
      const isHover = n.id === hover;
      cands.push({
        id: n.id,
        x,
        y: n.y,
        gap: (radius(n.degree) + 4) * s,
        w: (textWidth(shorten(n.title), fonts.label) + 6) * s,
        h: lh,
        priority: isSel ? 1e6 : isHover ? 9e5 : neighbours.has(n.id) ? 1e5 + n.degree : n.degree,
        force: isSel || isHover,
      });
    }
    if (selected) {
      for (const e of edges) {
        if (e.from !== selected && e.to !== selected) continue;
        const a = pos.get(e.from);
        const b = pos.get(e.to);
        if (!a || !b) continue;
        const mx = (X(a.x) + X(b.x)) / 2;
        const my = (a.y + b.y) / 2;
        if (!inView(mx, my)) continue;
        cands.push({ id: `e:${e.id}`, x: mx, y: my, gap: 6 * s, w: (textWidth(labelOf(L.relation, e.relation), fonts.label) * 0.86 + 6) * s, h: lh * 0.9, priority: 5e4 });
      }
    }
    const bounds = { x: view.x + 4 * s, y: view.y + 4 * s, w: view.w - 8 * s, h: view.h - 8 * s };
    return new Map(placeLabels(cands, obstacles, { dir: mirror ? -1 : 1, bounds }).map((p) => [p.id, p.box]));
  }, [view, fonts, overlays, s, nodes, edges, selected, hover, neighbours, pos, X, mirror, width, height, L]);

  // ── Keyboard ──────────────────────────────────────────────
  const focusId = active && pos.has(active) ? active : selected && pos.has(selected) ? selected : (nodes[0]?.id ?? null);
  function onKey(e: KeyboardEvent<SVGGElement>, id: string) {
    if (e.key === "+" || e.key === "=") return (e.preventDefault(), zoomCentre(1 / 1.4));
    if (e.key === "-" || e.key === "_") return (e.preventDefault(), zoomCentre(1.4));
    if (e.key === "0") return (e.preventDefault(), fit());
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
    const target = nodes[next];
    setActive(target.id);
    refs.current.get(target.id)?.focus({ preventScroll: true });
    // Keep the focused node on screen.
    const v = viewRef.current;
    if (v) {
      const x = X(target.x);
      const m = v.w * 0.06;
      if (x < v.x + m || x > v.x + v.w - m || target.y < v.y + m || target.y > v.y + v.h - m) animateTo({ ...v, x: x - v.w / 2, y: target.y - v.h / 2 });
    }
  }

  const tipAt = (edge: GraphEdge, cx: number, cy: number) => {
    const r = stage.current?.getBoundingClientRect();
    if (r && !gesture.current?.moved) setTip({ edge, x: cx - r.left, y: cy - r.top });
  };

  const mirrorUnit = mirror ? `translate(${width} 0) scale(${-width} ${height})` : `scale(${width} ${height})`;
  const centre = selected ?? hover;

  return (
    <div className="brain-map" ref={stage}>
      <span ref={probe} className="brain-probe brain-label-probe" aria-hidden="true" />
      <span ref={probeRegion} className="brain-probe brain-region-probe" aria-hidden="true" />
      {view && (
        <svg
          ref={svg}
          viewBox={`${view.x} ${view.y} ${view.w} ${view.h}`}
          className="brain-svg"
          role="group"
          aria-label={L.graphLabel}
          aria-describedby="brain-graph-help"
          preserveAspectRatio="xMidYMid meet"
          style={{ "--s": s } as CSSProperties}
          data-focus={centre ? "1" : "0"}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerEnd}
          onPointerCancel={onPointerEnd}
          onClick={(e) => {
            // A click on empty space (not a drag) clears the selection.
            if (e.target === e.currentTarget && !dragged.current && selected) onSelect(null);
          }}
        >
          <defs>
            <radialGradient id={`${uid}-depth`} cx="0.48" cy="0.42" r="0.62">
              <stop offset="0" className="brain-depth-in" />
              <stop offset="0.7" className="brain-depth-mid" />
              <stop offset="1" className="brain-depth-out" />
            </radialGradient>
            <clipPath id={`${uid}-clip`}>
              <path d={OUTLINE} />
            </clipPath>
          </defs>
          <g className="brain-anatomy" aria-hidden="true" transform={mirrorUnit}>
            <path d={STEM} className="brain-stem" vectorEffect="non-scaling-stroke" />
            <path d={OUTLINE} className="brain-outline" fill={`url(#${uid}-depth)`} vectorEffect="non-scaling-stroke" />
            <g clipPath={`url(#${uid}-clip)`}>
              <path d={OUTLINE} className="brain-rim" vectorEffect="non-scaling-stroke" />
              <path d={FOLDS} className="brain-folds" vectorEffect="non-scaling-stroke" />
            </g>
            {SULCI.map((d) => (
              <path key={d} d={d} className="brain-sulcus" vectorEffect="non-scaling-stroke" />
            ))}
          </g>
          <g aria-hidden="true">
            {REGION_LABELS.map((r) => (
              <text key={r.id} x={X(r.x * width)} y={r.y * height} textAnchor="middle" className="brain-region">
                {L.regions[r.id]}
              </text>
            ))}
          </g>

          <g aria-hidden="true">
            {edges.map((e) => {
              const a = pos.get(e.from);
              const b = pos.get(e.to);
              if (!a || !b) return null;
              const x1 = X(a.x);
              const x2 = X(b.x);
              const on = centre && (e.from === centre || e.to === centre);
              const angle = (Math.atan2(b.y - a.y, x2 - x1) * 180) / Math.PI;
              const marker = e.relation === "contradicts" ? "contradicts" : e.classification;
              return (
                <g key={e.id} className="brain-edge-group" data-on={on ? "1" : centre ? "dim" : "0"}>
                  <line x1={x1} y1={a.y} x2={x2} y2={b.y} className="brain-edge" data-c={e.classification} data-rel={e.relation} vectorEffect="non-scaling-stroke" />
                  {on && <line x1={x1} y1={a.y} x2={x2} y2={b.y} className="brain-edge-flow" data-rel={e.relation} pathLength={100} vectorEffect="non-scaling-stroke" />}
                  <path
                    d="M-4 -3.4 L3.6 0 L-4 3.4"
                    transform={`translate(${(x1 + x2) / 2} ${(a.y + b.y) / 2}) rotate(${angle}) scale(${s})`}
                    className="brain-arrow"
                    data-c={marker}
                    vectorEffect="non-scaling-stroke"
                  />
                  <line
                    x1={x1}
                    y1={a.y}
                    x2={x2}
                    y2={b.y}
                    className="brain-edge-hit"
                    vectorEffect="non-scaling-stroke"
                    onPointerEnter={(ev) => tipAt(e, ev.clientX, ev.clientY)}
                    onPointerMove={(ev) => tipAt(e, ev.clientX, ev.clientY)}
                    onPointerLeave={() => setTip((t) => (t?.edge.id === e.id ? null : t))}
                  />
                </g>
              );
            })}
          </g>

          {nodes.map((n, i) => {
            const isSel = n.id === selected;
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
                data-on={isSel ? "1" : centre && n.id !== centre && !neighbours.has(n.id) ? "dim" : "0"}
                transform={`translate(${X(n.x)} ${n.y}) scale(${s})`}
                style={{ "--i": Math.min(i, 60) } as CSSProperties}
                tabIndex={n.id === focusId ? 0 : -1}
                role="button"
                aria-pressed={isSel}
                aria-label={`${n.title} — ${labelOf(L.kind, n.kind)}`}
                onClick={() => {
                  if (!dragged.current) onSelect(isSel ? null : n.id);
                }}
                onPointerEnter={() => setHover(n.id)}
                onPointerLeave={() => setHover((h) => (h === n.id ? null : h))}
                onFocus={() => setActive(n.id)}
                onKeyDown={(e) => onKey(e, n.id)}
              >
                <circle r="20" className="brain-hit" />
                {isSel && <circle key={`pulse-${n.id}`} r={r} className="brain-pulse" />}
                <circle r={r} className="brain-dot" />
              </g>
            );
          })}

          <g aria-hidden="true" className="brain-labels">
            {nodes.map((n) => {
              const box = placement.get(n.id);
              if (!box) return null;
              return (
                <text
                  key={n.id}
                  x={box.x + box.w / 2}
                  y={box.y + box.h * 0.7}
                  textAnchor="middle"
                  className="brain-label"
                  data-on={n.id === selected ? "1" : centre && n.id !== centre && !neighbours.has(n.id) ? "dim" : "0"}
                >
                  {shorten(n.title)}
                </text>
              );
            })}
            {selected &&
              edges.map((e) => {
                const box = placement.get(`e:${e.id}`);
                if (!box) return null;
                return (
                  <text key={e.id} x={box.x + box.w / 2} y={box.y + box.h * 0.7} textAnchor="middle" className="brain-edge-label" data-rel={e.relation}>
                    {labelOf(L.relation, e.relation)}
                  </text>
                );
              })}
          </g>
        </svg>
      )}

      {tip && (
        // Pointer coordinates are physical, so this one box is placed from the physical top-left.
        <div className="brain-tip" role="tooltip" style={{ transform: `translate(${Math.round(tip.x)}px, ${Math.round(tip.y)}px)` }}>
          <p className="brain-tip-line">
            <bdi dir="auto">{pos.get(tip.edge.from)?.title}</bdi> <span className="brain-rel">{labelOf(L.relation, tip.edge.relation)}</span>{" "}
            <bdi dir="auto">{pos.get(tip.edge.to)?.title}</bdi>
          </p>
          {tip.edge.reason && (
            <p className="brain-tip-reason" dir="auto">
              {tip.edge.reason}
            </p>
          )}
          <p className="label" data-c={tip.edge.classification}>
            {L.classification[tip.edge.classification]}
          </p>
        </div>
      )}

      <div className="brain-zoom" role="group" aria-label={L.map.zoom} data-overlay="">
        <IconButton icon="plus" label={L.map.zoomIn} onClick={() => zoomCentre(1 / 1.4)} />
        <IconButton icon="minus" label={L.map.zoomOut} onClick={() => zoomCentre(1.4)} />
        <IconButton icon="fit" label={L.map.fit} onClick={fit} />
      </div>
      <p id="brain-graph-help" className="sr-only">
        {L.graphHelp}
      </p>
    </div>
  );
}

"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { detectWebGL2, prefersReducedMotion } from "@/components/mind/director";
import { BrainMark } from "@/components/world/BrainMark";
import { fmtDay, fmtMonth } from "@/components/evolution/format";
import type { RegionId } from "@/lib/graph/regions";
import type { Locale } from "@/lib/i18n/config";
import { layout as buildLayout, type WalkItem, type WalkLink } from "./walk";

const HomeWalkCanvas = dynamic(() => import("./HomeWalkCanvas"), { ssr: false });

export type HomeRegion = { id: RegionId; name: string; count: number; latest: { id: string; title: string } | null };
export type WalkLabels = { scene: string; latest: string; empty: string; skip: string; pause: string; play: string; open: string; inBrain: string; close: string };

/**
 * The home screen's way in: a person walks into the mind — a room built only from the
 * account's own knowledge. The intro can be skipped or paused; reduced motion starts at rest.
 * Without WebGL (or after a lost context) the brain engraving stands in, and the region names are
 * always DOM links, so nothing here depends on the canvas. A sheet opens a small card: its title,
 * its date, the way into the memory.
 */
export function HomeWalk({ items, links, regions, nowMs, labels: L, locale }: {
  items: WalkItem[];
  links: WalkLink[];
  regions: HomeRegion[];
  nowMs: number;
  labels: WalkLabels;
  locale: Locale;
}) {
  const [env, setEnv] = useState<{ webgl: boolean; reduced: boolean } | null>(null);
  const [lost, setLost] = useState(false);
  const [paused, setPaused] = useState(false);
  const [resting, setResting] = useState(false);
  const [skipKey, setSkipKey] = useState(0);
  const [hovered, setHovered] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const tags = useRef(new Map<string, HTMLElement>());
  const card = useRef<HTMLDivElement | null>(null);
  const layout = useMemo(() => buildLayout(items, links, nowMs), [items, links, nowMs]);
  const byId = useMemo(() => new Map(items.map((i) => [i.id, i])), [items]);
  const regionName = useMemo(() => new Map(regions.map((r) => [r.id, r.name])), [regions]);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const apply = () => setEnv({ webgl: detectWebGL2(), reduced: prefersReducedMotion() });
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, []);

  useEffect(() => {
    if (!selected) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setSelected(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selected]);

  const three = Boolean(env?.webgl) && !lost;
  const shown = selected ?? hovered;
  const item = shown ? byId.get(shown) : undefined;
  const sheet = shown ? layout.sheets.find((s) => s.id === shown) : undefined;

  return (
    <div className="home-walk" data-three={three ? "1" : undefined}>
      <div className="home-walk-stage">
        {three && env ? (
          <HomeWalkCanvas
            layout={layout}
            reduced={env.reduced}
            paused={paused}
            skipKey={skipKey}
            hovered={hovered}
            selected={selected}
            label={L.scene}
            onPick={(id) => setSelected((cur) => (id && cur !== id ? id : null))}
            onHover={setHovered}
            onResting={() => setResting(true)}
            onFrame={(scene, camera, w, h) => {
              // DOM follows the scene without React state: one style write per label per frame.
              for (const a of scene.labelAnchors(camera, w, h)) {
                const el = tags.current.get(a.key);
                if (!el) continue;
                el.style.left = `${a.x}px`;
                el.style.top = `${a.y}px`;
                el.dataset.placed = a.hidden || !scene.resting ? "0" : "1";
              }
              const c = card.current;
              const id = c?.dataset.id;
              if (c && id) {
                const p = scene.anchorOf(id, camera, w, h);
                if (p) {
                  c.style.left = `${Math.min(Math.max(p.x, 150), w - 150)}px`;
                  c.style.top = `${Math.max(p.y, 8)}px`;
                  c.dataset.placed = "1";
                } else c.dataset.placed = "0";
              }
            }}
            onLost={() => setLost(true)}
          />
        ) : (
          <BrainMark className="home-brain-mark" label={L.scene} />
        )}

        {three && (
          <>
            <ul className="home-walk-rings" aria-hidden="true">
              {layout.rings.map((r, i) => (
                <li
                  key={i}
                  ref={(el) => {
                    if (el) tags.current.set(`ring:${i}`, el);
                    else tags.current.delete(`ring:${i}`);
                  }}
                  className="home-walk-ring"
                >
                  {fmtMonth(r.at, locale)}
                </li>
              ))}
            </ul>
            <div className="home-walk-controls">
              {!resting && !env?.reduced && (
                <button type="button" className="btn btn-quiet" onClick={() => setSkipKey((k) => k + 1)}>
                  {L.skip}
                </button>
              )}
              {!env?.reduced && (
                <button type="button" className="btn btn-quiet" aria-pressed={paused} onClick={() => setPaused((p) => !p)}>
                  {paused ? L.play : L.pause}
                </button>
              )}
            </div>
          </>
        )}

        {three && item && sheet && (
          <div ref={card} data-id={item.id} className="home-walk-card paper" role={selected ? "dialog" : "status"} aria-label={item.title}>
            <p className="label">
              {regionName.get(sheet.region)} · {fmtDay(item.recordedAt, locale)}
            </p>
            <p className="home-walk-card-title" dir="auto">
              {item.title}
            </p>
            {selected && (
              <p className="home-walk-card-links">
                <Link href={`/${locale}/memories/${item.id}`} className="btn btn-quiet">
                  {L.open}
                </Link>
                <Link href={`/${locale}/brain?node=${item.id}`} className="btn btn-quiet">
                  {L.inBrain}
                </Link>
                <button type="button" className="btn btn-quiet" onClick={() => setSelected(null)}>
                  {L.close}
                </button>
              </p>
            )}
          </div>
        )}
      </div>

      <ul className="home-walk-regions" data-floating={three ? "1" : undefined}>
        {regions.map((r) => (
          <li
            key={r.id}
            ref={(el) => {
              if (el) tags.current.set(`region:${r.id}`, el);
              else tags.current.delete(`region:${r.id}`);
            }}
            className="home-brain-tag"
            data-region={r.id}
            data-empty={r.count === 0 ? "1" : undefined}
          >
            {r.latest ? (
              <Link href={`/${locale}/brain?node=${r.latest.id}`}>
                <span className="home-brain-name">
                  {r.name} <span className="latin">{r.count}</span>
                </span>
                <span className="home-brain-latest" dir="auto">
                  <span className="sr-only">{L.latest} </span>
                  {r.latest.title}
                </span>
              </Link>
            ) : (
              <span className="home-brain-name" title={L.empty}>
                {r.name}
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}

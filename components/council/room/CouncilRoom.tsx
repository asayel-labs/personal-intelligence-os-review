"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { detectWebGL2, prefersReducedMotion } from "@/components/mind/director";
import type { RoomState, SeatKey, SeatState } from "@/lib/council/room";
import type { Anchor } from "./RoomCanvas";

const RoomCanvas = dynamic(() => import("./RoomCanvas"), { ssr: false });

export type RoomLabels = {
  label: string;
  hint: string;
  close: string;
  seat: Record<Exclude<SeatState, "absent"> | "thinking", string>;
  reviewed: string;
  centre: string;
  names: Record<SeatKey, string>;
  roles: Record<SeatKey, string>;
  noWebgl: string;
};

/**
 * The room as an interface: busts in WebGL (optional), name plates in the DOM (always). A plate
 * is a button that opens that seat's panel — one opinion at a time, never all at once.
 */
export function CouncilRoom({ room, thinking, panels, labels: L, synthesisHref }: {
  room: RoomState;
  thinking: SeatKey[];
  panels: Partial<Record<SeatKey, ReactNode>>;
  labels: RoomLabels;
  synthesisHref: string | null;
}) {
  const [env, setEnv] = useState<{ webgl: boolean; reduced: boolean } | null>(null);
  const [lost, setLost] = useState(false);
  const [open, setOpen] = useState<SeatKey | null>(null);
  const plates = useRef(new Map<string, HTMLElement>());
  const opener = useRef<HTMLElement | null>(null);
  const drawer = useRef<HTMLElement | null>(null);

  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const apply = () => setEnv({ webgl: detectWebGL2(), reduced: prefersReducedMotion() });
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, []);

  const seats = room.seats.filter((s) => s.state !== "absent");
  const three = Boolean(env?.webgl) && !lost;

  const toggle = useCallback((key: SeatKey | null, from?: HTMLElement | null) => {
    setOpen((cur) => {
      const next = cur === key ? null : key;
      if (next && from) opener.current = from;
      return next;
    });
  }, []);

  // Focus moves into the panel when it opens and back to its plate when it closes.
  useEffect(() => {
    if (open) drawer.current?.focus();
    else opener.current?.focus({ preventScroll: true });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  // Plates follow their busts each rendered frame (direct style writes, no React state).
  const onAnchors = useCallback((anchors: Anchor[]) => {
    for (const a of anchors) {
      const el = plates.current.get(a.key);
      if (!el) continue;
      el.style.transform = `translate(${Math.round(a.x)}px, ${Math.round(a.y)}px) translate(-50%, -100%)`;
      el.style.visibility = a.behind ? "hidden" : "";
    }
  }, []);

  const stateOf = (key: SeatKey, s: Exclude<SeatState, "absent">) => (thinking.includes(key) ? "thinking" : s);

  return (
    <section className="cr-room" aria-label={L.label} data-three={three ? "1" : "0"} data-open={open ? "1" : "0"}>
      <div className="cr-room-stage">
        {three && env && (
          <div className="cr-room-canvas" aria-hidden="false">
            <RoomCanvas
              room={room}
              thinking={thinking}
              selected={open}
              reduced={env.reduced}
              label={L.label}
              onPick={(key) => {
                if (key === "centre") {
                  if (synthesisHref) document.querySelector(synthesisHref)?.scrollIntoView({ behavior: env.reduced ? "auto" : "smooth" });
                  return;
                }
                if (key) toggle(key as SeatKey, plates.current.get(key) ?? null);
              }}
              onAnchors={onAnchors}
              onLost={() => setLost(true)}
            />
          </div>
        )}
        <ul className="cr-plates" role="list">
          {seats.map((s) => {
            const state = stateOf(s.role, s.state as Exclude<SeatState, "absent">);
            return (
              <li key={s.role} className="cr-plate-slot" data-seat={s.role}>
                <button
                  type="button"
                  className="cr-plate"
                  data-state={state}
                  data-open={open === s.role ? "1" : undefined}
                  aria-expanded={open === s.role}
                  aria-controls="cr-drawer"
                  ref={(el) => {
                    if (el) plates.current.set(s.role, el);
                    else plates.current.delete(s.role);
                  }}
                  onClick={(e) => toggle(s.role, e.currentTarget)}
                >
                  <span className="cr-plate-name">{L.names[s.role]}</span>
                  <span className="cr-plate-role">{L.roles[s.role]}</span>
                  <span className="cr-plate-state">
                    <span className="cr-plate-dot" aria-hidden="true" />
                    {L.seat[state]}
                    {s.reviewed === "done" && <> · {L.reviewed}</>}
                  </span>
                </button>
              </li>
            );
          })}
          <li className="cr-plate-slot" data-seat="centre">
            {synthesisHref ? (
              <a
                href={synthesisHref}
                className="cr-plate cr-plate-centre"
                data-centre={room.centre}
                ref={(el) => {
                  if (el) plates.current.set("centre", el);
                }}
              >
                {L.centre}
              </a>
            ) : (
              <p
                className="cr-plate cr-plate-centre"
                data-centre={room.centre}
                ref={(el) => {
                  if (el) plates.current.set("centre", el);
                }}
              >
                {L.centre}
              </p>
            )}
          </li>
        </ul>
        {!three && env && <p className="cr-room-note">{L.noWebgl}</p>}
      </div>
      <p className="cr-room-hint field-hint">{L.hint}</p>

      <aside
        id="cr-drawer"
        className="cr-drawer"
        hidden={!open}
        tabIndex={-1}
        ref={drawer}
        aria-labelledby={open ? `cr-drawer-${open}` : undefined}
      >
        {open && (
          <>
            <div className="cr-drawer-head">
              <h2 id={`cr-drawer-${open}`} className="display display-sm">
                {L.names[open]}
                <span className="cr-drawer-role">{L.roles[open]}</span>
              </h2>
              <button type="button" className="btn btn-quiet cr-drawer-close" onClick={() => setOpen(null)}>
                {L.close}
              </button>
            </div>
            <div className="cr-drawer-body">{panels[open]}</div>
          </>
        )}
      </aside>
    </section>
  );
}

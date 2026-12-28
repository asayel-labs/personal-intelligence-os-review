"use client";

import dynamic from "next/dynamic";
import { useCallback, useEffect, useRef, useState } from "react";
import { detectWebGL2, prefersReducedMotion } from "@/components/mind/director";
import type { RoomState, SeatKey } from "@/lib/council/room";
import type { Anchor } from "./RoomCanvas";

const RoomCanvas = dynamic(() => import("./RoomCanvas"), { ssr: false });

const ORDER: SeatKey[] = ["strategic", "technical", "critical", "creative", "chair"];
/** Before a session exists the table is set and every advisor waits; nothing is in flight. */
const WAITING: RoomState = {
  mode: "full",
  seats: ORDER.map((role) => ({ role, state: "waiting", reviewed: null })),
  next: [],
  nextKind: "frame",
  evidence: 0,
  threads: [],
  map: null,
  centre: "blank",
  halted: null,
};

/**
 * The Council's entry: the room comes first — the table, the chairs, the five advisors —
 * and the question is asked in front of it. Names are DOM (always readable); WebGL is optional.
 */
export function EntryRoom({ names, roles, label }: { names: Record<SeatKey, string>; roles: Record<SeatKey, string>; label: string }) {
  const [env, setEnv] = useState<{ webgl: boolean; reduced: boolean } | null>(null);
  const [lost, setLost] = useState(false);
  const plates = useRef(new Map<string, HTMLElement>());

  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)");
    const apply = () => setEnv({ webgl: detectWebGL2(), reduced: prefersReducedMotion() });
    apply();
    mq.addEventListener("change", apply);
    return () => mq.removeEventListener("change", apply);
  }, []);

  const onAnchors = useCallback((anchors: Anchor[]) => {
    for (const a of anchors) {
      const el = plates.current.get(a.key);
      if (!el) continue;
      el.style.transform = `translate(${Math.round(a.x)}px, ${Math.round(a.y)}px) translate(-50%, -100%)`;
      el.style.visibility = a.behind ? "hidden" : "";
    }
  }, []);

  const three = Boolean(env?.webgl) && !lost;
  return (
    <div className="cr-entry" data-three={three ? "1" : "0"}>
      {three && env && (
        <div className="cr-room-canvas">
          <RoomCanvas room={WAITING} thinking={[]} selected={null} reduced={env.reduced} label={label} onPick={() => undefined} onAnchors={onAnchors} onLost={() => setLost(true)} />
        </div>
      )}
      <ul className="cr-plates cr-entry-plates" aria-label={label}>
        {ORDER.map((k) => (
          <li
            key={k}
            className="cr-plate-slot"
            data-seat={k}
            ref={(el) => {
              if (el) plates.current.set(k, el);
              else plates.current.delete(k);
            }}
          >
            <span className="cr-plate cr-plate-static">
              <span className="cr-plate-name">{names[k]}</span>
              <span className="cr-plate-role">{roles[k]}</span>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

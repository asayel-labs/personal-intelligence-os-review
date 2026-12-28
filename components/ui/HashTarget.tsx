"use client";

import { useEffect } from "react";

const SETTLE_MS = 4000;

/**
 * Sections stream in after the page opens, so the browser's own jump to `#section` lands early or finds nothing.
 * This keeps the target in view while the page fills, and lets go as soon as the reader moves.
 */
export function HashTarget() {
  useEffect(() => {
    if (!location.hash) return;
    const align = () => {
      let id = location.hash.slice(1);
      try { id = decodeURIComponent(id); } catch { /* a malformed address is used as it is */ }
      document.getElementById(id)?.scrollIntoView({ block: "start", behavior: "instant" });
    };
    const watch = new ResizeObserver(align);
    const moves = ["wheel", "touchstart", "keydown", "pointerdown"] as const;
    const stop = () => {
      watch.disconnect();
      clearTimeout(timer);
      for (const m of moves) removeEventListener(m, stop);
    };
    const timer = setTimeout(stop, SETTLE_MS);
    for (const m of moves) addEventListener(m, stop, { passive: true });
    watch.observe(document.body);
    return stop;
  }, []);
  return null;
}

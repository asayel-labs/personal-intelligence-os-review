import type * as THREE from "three";

/**
 * A scene's logic, kept outside React: built once, fed state, asked each frame whether it still
 * moves. The host renders on demand, so a scene at rest costs no frames.
 */
export interface Director {
  attach(scene: THREE.Scene, camera: THREE.PerspectiveCamera): void;
  /** Advance by dt seconds; return true while anything still moves (the host keeps rendering). */
  update(dt: number, camera: THREE.PerspectiveCamera, aspect: number): boolean;
  setReduced(reduced: boolean): void;
  /** Id of what the ray hits first, or null. */
  pick?(ray: THREE.Raycaster): string | null;
  /** Bounded orbit by a pointer drag, in pixels. */
  dragBy?(dx: number, dy: number): void;
  dispose(): void;
}

/** WebGL2 with a real context (not just the API): the 3D layer is optional, never required. */
export function detectWebGL2(): boolean {
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl2");
    const ok = Boolean(gl);
    gl?.getExtension("WEBGL_lose_context")?.loseContext();
    return ok;
  } catch {
    return false;
  }
}

export function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/** Ease used everywhere in the scenes: the token --ease-out, cubic-bezier(.16,.6,.2,1), approximated. */
export function easeOut(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  return 1 - Math.pow(1 - x, 3.2);
}

/** Critically-damped approach of `current` to `target`; returns the new value. */
export function approach(current: number, target: number, rate: number, dt: number): number {
  return target + (current - target) * Math.exp(-rate * dt);
}

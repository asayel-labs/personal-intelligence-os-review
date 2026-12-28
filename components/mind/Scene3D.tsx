"use client";

import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { useEffect, useRef } from "react";
import * as THREE from "three";
import type { Director } from "./director";

export type Scene3DProps = {
  /** Called once per mount (StrictMode-safe): builds the scene's director. */
  create: () => Director;
  reduced: boolean;
  /** Bump to wake the render loop after feeding the director new state. */
  wakeKey?: unknown;
  camera: { fov: number; position: [number, number, number] };
  onPick?: (id: string | null) => void;
  onHover?: (id: string | null) => void;
  /** After each rendered frame, for DOM overlays that follow the scene (no React state). */
  onFrame?: (camera: THREE.PerspectiveCamera, width: number, height: number) => void;
  onReady?: (director: Director) => void;
  onLost?: () => void;
  label: string;
};

function Host({ create, reduced, wakeKey, onPick, onHover, onFrame, onReady, onLost }: Omit<Scene3DProps, "camera" | "label">) {
  const { scene, camera, invalidate, gl, size } = useThree();
  const director = useRef<Director | null>(null);
  const visible = useRef(true);
  const cbs = useRef({ onPick, onHover, onFrame, onReady, onLost });
  useEffect(() => {
    cbs.current = { onPick, onHover, onFrame, onReady, onLost };
  });

  useEffect(() => {
    const d = create();
    d.setReduced(reduced);
    d.attach(scene, camera as THREE.PerspectiveCamera);
    director.current = d;
    cbs.current.onReady?.(d);
    invalidate();
    return () => {
      director.current = null;
      d.dispose();
    };
    // Built once per mount; state arrives through the director, not by rebuilding.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scene]);

  useEffect(() => {
    director.current?.setReduced(reduced);
    invalidate();
  }, [reduced, invalidate]);

  useEffect(() => {
    invalidate();
  }, [wakeKey, invalidate]);

  // Off-screen or hidden tab: stop asking for frames (the director keeps its state).
  useEffect(() => {
    const el = gl.domElement;
    const io = new IntersectionObserver(([e]) => {
      visible.current = e.isIntersecting;
      if (visible.current) invalidate();
    });
    io.observe(el);
    const onVis = () => {
      if (!document.hidden) invalidate();
    };
    document.addEventListener("visibilitychange", onVis);
    return () => {
      io.disconnect();
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [gl, invalidate]);

  // Pointer: click to pick, bounded drag, hover (desktop only), context loss.
  useEffect(() => {
    const el = gl.domElement;
    const ray = new THREE.Raycaster();
    const ndc = (e: PointerEvent) => {
      const r = el.getBoundingClientRect();
      return new THREE.Vector2(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
    };
    const pickAt = (e: PointerEvent) => {
      ray.setFromCamera(ndc(e), camera);
      return director.current?.pick?.(ray) ?? null;
    };
    let down: { x: number; y: number; moved: number } | null = null;
    let hovered: string | null = null;
    const onDown = (e: PointerEvent) => {
      down = { x: e.clientX, y: e.clientY, moved: 0 };
    };
    const onMove = (e: PointerEvent) => {
      if (down && e.pointerType !== "touch" && e.buttons) {
        const dx = e.clientX - down.x;
        const dy = e.clientY - down.y;
        down.moved += Math.abs(dx) + Math.abs(dy);
        down.x = e.clientX;
        down.y = e.clientY;
        if (director.current?.dragBy) {
          director.current.dragBy(dx, dy);
          invalidate();
        }
        return;
      }
      if (e.pointerType === "mouse") {
        const id = pickAt(e);
        if (id !== hovered) {
          hovered = id;
          el.style.cursor = id ? "pointer" : "";
          cbs.current.onHover?.(id);
          invalidate();
        }
      }
    };
    const onUp = (e: PointerEvent) => {
      if (down && down.moved < 6) {
        cbs.current.onPick?.(pickAt(e));
        invalidate();
      }
      down = null;
    };
    const onLeave = () => {
      if (hovered) {
        cbs.current.onHover?.(null);
        invalidate();
      }
      hovered = null;
      el.style.cursor = "";
    };
    const lost = (e: Event) => {
      e.preventDefault();
      cbs.current.onLost?.();
    };
    el.addEventListener("pointerdown", onDown);
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerup", onUp);
    el.addEventListener("pointerleave", onLeave);
    el.addEventListener("webglcontextlost", lost);
    return () => {
      el.removeEventListener("pointerdown", onDown);
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerup", onUp);
      el.removeEventListener("pointerleave", onLeave);
      el.removeEventListener("webglcontextlost", lost);
    };
  }, [gl, camera, invalidate]);

  useFrame((_, dt) => {
    const d = director.current;
    if (!d) return;
    const cam = camera as THREE.PerspectiveCamera;
    const moving = d.update(Math.min(dt, 0.05), cam, size.width / Math.max(1, size.height));
    cbs.current.onFrame?.(cam, size.width, size.height);
    if (moving && visible.current && !document.hidden) invalidate();
  });
  return null;
}

/** One lazily-loaded canvas per screen, rendered on demand; the DOM stays the accessible layer. */
export default function Scene3D({ camera, label, ...props }: Scene3DProps) {
  return (
    <Canvas
      frameloop="demand"
      dpr={[1, 1.75]}
      camera={{ fov: camera.fov, near: 0.1, far: 60, position: camera.position }}
      gl={{ antialias: true, powerPreference: "default" }}
      aria-label={label}
      role="img"
      onCreated={({ gl }) => {
        gl.toneMapping = THREE.NeutralToneMapping;
        gl.toneMappingExposure = 1.0;
        // Soft shadows for the one light per scene that casts them; maps update only on rendered frames.
        gl.shadowMap.enabled = true;
        gl.shadowMap.type = THREE.PCFSoftShadowMap;
      }}
    >
      <Host {...props} />
    </Canvas>
  );
}

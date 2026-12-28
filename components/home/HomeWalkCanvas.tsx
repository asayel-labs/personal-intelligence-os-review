"use client";

import { useEffect, useRef } from "react";
import Scene3D from "@/components/mind/Scene3D";
import { MindWalkScene } from "./mindWalkScene";
import type { Layout } from "./walk";

/** The WebGL half of the home scene; loaded only when WebGL2 is available (three.js stays out of the page bundle). */
export default function HomeWalkCanvas(props: {
  layout: Layout;
  reduced: boolean;
  paused: boolean;
  skipKey: number;
  hovered: string | null;
  selected: string | null;
  label: string;
  onPick: (id: string | null) => void;
  onHover: (id: string | null) => void;
  onResting: () => void;
  onFrame: (scene: MindWalkScene, camera: import("three").Camera, w: number, h: number) => void;
  onLost: () => void;
}) {
  const scene = useRef<MindWalkScene | null>(null);
  const { layout, paused, skipKey, hovered, selected } = props;
  const cbs = useRef(props);
  useEffect(() => {
    cbs.current = props;
  });

  useEffect(() => {
    scene.current?.setLayout(layout);
  }, [layout]);
  useEffect(() => {
    scene.current?.setPaused(paused);
  }, [paused]);
  useEffect(() => {
    if (skipKey) scene.current?.skip();
  }, [skipKey]);
  useEffect(() => {
    scene.current?.setHovered(hovered);
    scene.current?.setSelected(selected);
  }, [hovered, selected]);

  return (
    <Scene3D
      label={props.label}
      reduced={props.reduced}
      wakeKey={`${paused}|${skipKey}|${hovered}|${selected}|${layout.sheets.length}`}
      camera={{ fov: 34, position: [0, 1.9, -12] }}
      create={() => {
        const s = new MindWalkScene();
        s.onPhase = (p) => {
          if (p === "resting") cbs.current.onResting();
        };
        scene.current = s;
        return s;
      }}
      onReady={() => {
        scene.current?.setLayout(layout);
        scene.current?.setPaused(paused);
      }}
      onPick={(id) => cbs.current.onPick(id)}
      onHover={(id) => cbs.current.onHover(id)}
      onFrame={(camera, w, h) => {
        if (scene.current) cbs.current.onFrame(scene.current, camera, w, h);
      }}
      onLost={() => cbs.current.onLost()}
    />
  );
}

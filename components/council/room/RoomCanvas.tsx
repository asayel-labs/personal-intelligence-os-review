"use client";

import { useEffect, useRef } from "react";
import Scene3D from "@/components/mind/Scene3D";
import type { RoomState, SeatKey } from "@/lib/council/room";
import { CouncilScene } from "./councilScene";

export type Anchor = { key: string; x: number; y: number; behind: boolean };

/** The WebGL half of the room; loaded only when WebGL2 is available (three.js stays out of the page bundle). */
export default function RoomCanvas(props: {
  room: RoomState;
  thinking: SeatKey[];
  selected: SeatKey | null;
  reduced: boolean;
  label: string;
  onPick: (key: string | null) => void;
  onAnchors: (anchors: Anchor[], w: number, h: number) => void;
  onLost: () => void;
}) {
  const scene = useRef<CouncilScene | null>(null);
  const { room, thinking, selected } = props;
  const thinkingKey = thinking.join(",");
  const hovered = useRef<SeatKey | null>(null);

  useEffect(() => {
    scene.current?.setState(room, thinking);
    // thinkingKey stands in for the array identity
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [room, thinkingKey]);
  useEffect(() => {
    scene.current?.setSelected(selected);
  }, [selected]);

  return (
    <Scene3D
      label={props.label}
      reduced={props.reduced}
      wakeKey={`${thinkingKey}|${selected}|${room.centre}|${room.seats.map((s) => s.state).join("")}|${room.threads.length}`}
      camera={{ fov: 34, position: [0, 3.1, 6.6] }}
      create={() => {
        const s = new CouncilScene();
        scene.current = s;
        return s;
      }}
      onReady={() => {
        scene.current?.setState(room, thinking);
        scene.current?.setSelected(selected);
      }}
      onPick={props.onPick}
      onHover={(id) => {
        const key = id && id !== "centre" ? (id as SeatKey) : null;
        if (key === hovered.current) return;
        hovered.current = key;
        scene.current?.setHovered(key);
      }}
      onFrame={(camera, w, h) => {
        const s = scene.current;
        if (s) props.onAnchors(s.anchors(camera, w, h), w, h);
      }}
      onLost={props.onLost}
    />
  );
}

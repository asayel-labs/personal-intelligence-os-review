"use client";

import { useState, type ComponentProps, type ReactNode } from "react";
import type { RoomState, SeatKey } from "@/lib/council/room";
import { CouncilRunner } from "./CouncilRunner";
import { CouncilRoom, type RoomLabels } from "./room/CouncilRoom";

/** The room and the step runner share one live fact: which seats are working right now. */
export function CouncilStage({ runner, room, panels, roomLabels, synthesisHref, children }: {
  runner: Omit<ComponentProps<typeof CouncilRunner>, "onPendingChange">;
  room: RoomState;
  panels: Partial<Record<SeatKey, ReactNode>>;
  roomLabels: RoomLabels;
  synthesisHref: string | null;
  children?: ReactNode;
}) {
  const [pending, setPending] = useState(false);
  return (
    <>
      <CouncilRoom room={room} thinking={pending ? room.next : []} panels={panels} labels={roomLabels} synthesisHref={synthesisHref} />
      {children}
      <CouncilRunner {...runner} onPendingChange={setPending} />
    </>
  );
}

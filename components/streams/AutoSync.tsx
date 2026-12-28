"use client";

import { useEffect, useRef } from "react";
import { syncAction } from "@/lib/connectors/actions";
import { receiveAction } from "@/lib/external/actions";

/** When the owner opens the app: what outside tools sent becomes proposals, and a stream not read for a day is read. Silent. */
export function AutoSync({ ids, sent }: { ids: string[]; sent: boolean }) {
  const done = useRef(new Set<string>());
  const key = ids.join();
  useEffect(() => {
    void (async () => {
      for (const id of key.split(",").filter(Boolean)) {
        if (done.current.has(id)) continue;
        done.current.add(id);
        await syncAction(id, "auto").catch(() => {});
      }
    })();
  }, [key]);
  useEffect(() => {
    if (sent) void receiveAction().catch(() => {});
  }, [sent]);
  return null;
}

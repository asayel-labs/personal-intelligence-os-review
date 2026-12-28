"use server";

import { refresh } from "next/cache";
import { z } from "zod";
import { context } from "@/lib/memory/service";
import * as streams from "./service";
import { syncConnection, type SyncResult } from "./sync";
import { ProviderError, type Choice, type ErrorCode } from "./types";

// Owner actions on «مصادر المعرفة». Each verifies the session, validates its input and answers with codes only.
const uuid = z.string().uuid();
const ids = z.array(z.string().min(1).max(400)).max(streams.MAX_RESOURCES);
type Failed = { ok: false; error: ErrorCode | "failed" };
const failed = (e: unknown): Failed => ({ ok: false, error: e instanceof ProviderError ? e.code : "failed" });

export async function syncAction(id: string, trigger: "manual" | "auto"): Promise<SyncResult> {
  const p = z.object({ id: uuid, trigger: z.enum(["manual", "auto"]) }).safeParse({ id, trigger });
  if (!p.success) return { ok: false, error: "not_found" };
  const r = await syncConnection(await context(), p.data.id, p.data.trigger);
  refresh();
  return r;
}

export async function choicesAction(id: string): Promise<{ ok: true; choices: (Choice & { followed: boolean })[] } | Failed> {
  try {
    return { ok: true, choices: await streams.choices(await context(), uuid.parse(id)) };
  } catch (e) {
    return failed(e);
  }
}

export async function followAction(id: string, externalIds: string[]): Promise<{ ok: true } | Failed> {
  try {
    await streams.setFollowed(await context(), uuid.parse(id), ids.parse(externalIds));
    refresh();
    return { ok: true };
  } catch (e) {
    return failed(e);
  }
}

export async function pauseAction(id: string, paused: boolean): Promise<{ ok: boolean }> {
  const ok = await streams.setPaused(await context(), uuid.parse(id), paused === true);
  refresh();
  return { ok };
}

export async function streamAiAction(id: string, allow: boolean): Promise<{ ok: boolean }> {
  const ok = await streams.setStreamAi(await context(), uuid.parse(id), allow === true ? "allowed" : "private");
  refresh();
  return { ok };
}

export async function effectAction(id: string): Promise<({ ok: true } & streams.Effect) | Failed> {
  try {
    return { ok: true, ...(await streams.effectOf(await context(), uuid.parse(id))) };
  } catch (e) {
    return failed(e);
  }
}

const how = z.object({ removeImported: z.boolean(), keep: z.array(uuid).max(5000), seen: z.array(uuid).max(5000) });
export async function disconnectAction(id: string, choice: z.input<typeof how>): Promise<streams.Disconnected> {
  try {
    const r = await streams.disconnect(await context(), uuid.parse(id), how.parse(choice));
    refresh();
    return r;
  } catch {
    return { ok: false, revoked: false, shared: false, removed: null };
  }
}

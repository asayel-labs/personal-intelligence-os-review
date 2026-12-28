"use server";

import { refresh, revalidatePath } from "next/cache";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { context } from "@/lib/memory/service";
import { findClient } from "./client";
import { answerUrl, hash, onlyWhole, readRequest, redirectAllowed, REQUEST_COOKIE, resourceOf, SCOPES, secret, serverOrigin } from "./oauth";
import { receive } from "./receive";
import { setShared } from "./service";

const uuid = z.string().uuid();
const ids = z.array(uuid).max(2000);

export async function shareAction(share: string[], close: string[]): Promise<{ ok: boolean }> {
  const p = z.object({ share: ids, close: ids }).safeParse({ share, close });
  if (!p.success) return { ok: false };
  const ctx = await context();
  // Closing first: if the second half fails, less is shared than asked, never more.
  const ok = (await setShared(ctx, p.data.close, false)) && (await setShared(ctx, p.data.share, true));
  refresh();
  return { ok };
}

/** The switch on an item's own page. */
export async function shareOneAction(fd: FormData): Promise<void> {
  const id = uuid.safeParse(fd.get("id"));
  if (!id.success) return;
  await setShared(await context(), [id.data], fd.get("share") === "1");
  revalidatePath("/[lang]", "layout");
}

/** What a connected tool may do, changed without connecting it again. */
export async function scopesAction(id: string, wanted: string[]): Promise<{ ok: boolean }> {
  const p = z.object({ id: uuid, wanted: z.array(z.enum(SCOPES)).max(SCOPES.length) }).safeParse({ id, wanted });
  const scopes = p.success ? onlyWhole(p.data.wanted) : [];
  if (!p.success || !scopes.length) return { ok: false };
  const { error } = await (await context()).db.rpc("set_mcp_scopes", { p_id: p.data.id, p_scopes: scopes });
  refresh();
  return { ok: !error };
}

/** Whether what the owner approves from now on is shared with the tools they allowed to read. */
export async function shareNewAction(on: boolean): Promise<{ ok: boolean }> {
  const ctx = await context();
  const { data, error } = await ctx.db.from("profiles").update({ share_new: on === true }).eq("user_id", ctx.user.id).eq("is_demo", false).select("user_id");
  refresh();
  return { ok: !error && data.length === 1 };
}

/** What outside tools sent becomes proposals. Runs when the owner opens the app; silent. */
export async function receiveAction(): Promise<{ proposed: number }> {
  const r = await receive(await context());
  refresh();
  return r;
}

export async function endAccessAction(id: string): Promise<{ ok: boolean }> {
  const p = uuid.safeParse(id);
  if (!p.success) return { ok: false };
  const { error } = await (await context()).db.rpc("revoke_mcp_grant", { p_id: p.data });
  refresh();
  return { ok: !error };
}

export type DecideState = { error: "expired" | "failed" | "none" } | undefined;

/**
 * The owner's answer. The whole request travels in the form that was on the screen and is checked again,
 * so a second request opened in another tab cannot take the place of the one that was read.
 */
export async function decideAction(_prev: DecideState, fd: FormData): Promise<DecideState> {
  const ctx = await context();
  const origin = serverOrigin((await headers()).get("host"));
  const q = new URLSearchParams(String(fd.get("request") ?? "").slice(0, 4000));
  const client = await findClient(q.get("client_id"));
  if (!origin || !client || !redirectAllowed(client, q.get("redirect_uri") ?? "")) return { error: "expired" };
  const r = readRequest(q, origin);
  if (!r.ok) return { error: "expired" };
  const { redirectUri, state, challenge } = r.request;

  let answer: Record<string, string> = { error: "access_denied" };
  if (fd.get("decision") === "allow") {
    const scopes = onlyWhole(SCOPES.filter((s) => r.request.scopes.includes(s) && fd.get(s) === "on"));
    if (!scopes.length) return { error: "none" };
    const code = secret();
    const { error } = await ctx.db.rpc("mcp_consent", {
      p_client_id: client.id, p_client_name: client.name, p_client_host: client.host, p_redirect_uri: redirectUri,
      p_challenge: challenge, p_resource: resourceOf(origin), p_scopes: scopes, p_code_hash: hash(code),
    });
    if (error) return { error: "failed" };
    answer = { code };
  }
  (await cookies()).delete(REQUEST_COOKIE);
  redirect(answerUrl(redirectUri, origin, state, answer));
}

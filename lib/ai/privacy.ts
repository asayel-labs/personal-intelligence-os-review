import "server-only";
import type { ServerClient } from "@/lib/supabase/server";
import { AiError } from "./errors";
import { privateFragments, containsFragment } from "./privacy-text";

/**
 * Per-item AI access. A memory marked `private` never reaches a model: not its versions
 * (any version, past or present), not the source excerpts its evidence cites, not as a graph
 * neighbour. Two layers:
 *   1. each AI path drops private items before it builds a prompt or an embedding batch (`loadFence`);
 *   2. `assertNoPrivate` runs inside `structured()` and `embed()` on the exact text about to leave
 *      the server and refuses the call if it holds a fragment of a private item.
 * Anything that cannot be read fails closed: no fence, no call.
 */
export type Fence = {
  memoryIds: Set<string>;
  versionIds: Set<string>;
  /** Excerpts of private sources, and excerpts cited by private memories. */
  chunkIds: Set<string>;
  /** The second group alone: queries that already filter private sources need only these. */
  citedChunkIds: Set<string>;
  /** Normalised verbatim fragments of private titles/contents (see privacy-text.ts). */
  fragments: string[];
};

const EMPTY: Fence = { memoryIds: new Set(), versionIds: new Set(), chunkIds: new Set(), citedChunkIds: new Set(), fragments: [] };

// One fence per request client (clients are created per request, never shared — lib/supabase/server).
const cache = new WeakMap<object, Promise<Fence>>();

export function loadFence(db: ServerClient): Promise<Fence> {
  let p = cache.get(db);
  if (!p) {
    p = readFence(db);
    cache.set(db, p);
    p.catch(() => cache.delete(db)); // a failure is not remembered: the next call reads again (and fails closed again)
  }
  return p;
}

const withheld = () => new AiError("refused", "private knowledge withheld from the model");

const PAGE = 1000; // PostgREST's row limit: a longer answer would be cut silently
type Page<T> = PromiseLike<{ data: T[] | null; error: unknown }>;
/** Every row, page by page. A failed page withholds everything. */
async function every<T>(page: (from: number, to: number) => Page<T>): Promise<T[]> {
  const out: T[] = [];
  for (let at = 0; ; at += PAGE) {
    const { data, error } = await page(at, at + PAGE - 1);
    if (error || !data) throw withheld();
    out.push(...data);
    if (data.length < PAGE) return out;
  }
}
const parts = <T,>(xs: T[]) => Array.from({ length: Math.ceil(xs.length / 100) }, (_, i) => xs.slice(i * 100, i * 100 + 100));

async function readFence(db: ServerClient): Promise<Fence> {
  // RLS: only the caller's own rows. Anything not explicitly 'allowed' counts as private.
  const [mems, sources] = await Promise.all([
    every((a, b) => db.from("memories").select("id").neq("ai_access", "allowed").order("id").range(a, b)),
    every((a, b) => db.from("sources").select("id").neq("ai_access", "allowed").order("id").range(a, b)),
  ]);
  if (!mems.length && !sources.length) return EMPTY;
  const memoryIds = new Set(mems.map((m) => m.id));

  // Every excerpt of a private source (a connected account the owner kept private).
  const chunkIds = new Set<string>();
  for (const ids of parts(sources.map((s) => s.id))) {
    for (const c of await every((a, b) => db.from("source_chunks").select("id").in("source_id", ids).order("id").range(a, b))) chunkIds.add(c.id);
  }

  const versions: { id: string; title: string | null; content: string | null }[] = [];
  for (const ids of parts([...memoryIds])) {
    versions.push(...(await every((a, b) => db.from("memory_versions").select("id, title, content").in("memory_id", ids).order("id").range(a, b))));
  }
  const versionIds = new Set(versions.map((v) => v.id));

  // Source excerpts cited as evidence for any version of a private memory (closed evidence too).
  const citedChunkIds = new Set<string>();
  for (const ids of parts([...versionIds])) {
    const rows = await every((a, b) => db.from("evidence").select("id, cited_chunk_id").in("subject_version_id", ids).not("cited_chunk_id", "is", null).order("id").range(a, b));
    for (const r of rows) if (r.cited_chunk_id && !chunkIds.has(r.cited_chunk_id)) citedChunkIds.add(r.cited_chunk_id);
  }
  for (const id of citedChunkIds) chunkIds.add(id);

  // Text shared verbatim with an allowed memory is not private (the owner allowed it there).
  const allowed = versions.length
    ? await every((a, b) => db.from("memory_versions").select("id, title, content, memories!inner(ai_access)").eq("memories.ai_access", "allowed").is("redacted_at", null).order("id").range(a, b))
    : [];
  const fragments = privateFragments(
    versions.flatMap((v) => [v.title ?? "", v.content ?? ""]),
    allowed.flatMap((v) => [v.title ?? "", v.content ?? ""]),
  );
  return { memoryIds, versionIds, chunkIds, citedChunkIds, fragments };
}

/** Layer 1 helper: true when an item may be sent to a model. */
export function aiAllowed(fence: Fence, item: { memoryId?: string | null; ref?: { type: "version" | "chunk"; id: string }; versionId?: string; chunkId?: string }): boolean {
  if (item.memoryId && fence.memoryIds.has(item.memoryId)) return false;
  const vid = item.versionId ?? (item.ref?.type === "version" ? item.ref.id : undefined);
  const cid = item.chunkId ?? (item.ref?.type === "chunk" ? item.ref.id : undefined);
  if (vid && fence.versionIds.has(vid)) return false;
  if (cid && fence.chunkIds.has(cid)) return false;
  return true;
}

/** Layer 2: the text about to be sent. Throws AiError("refused") when it carries private text. */
export async function assertNoPrivate(db: ServerClient, parts: string[]): Promise<void> {
  const fence = await loadFence(db);
  if (fence.fragments.length && containsFragment(parts, fence.fragments)) throw withheld();
}

"use server";

import { excerpt } from "@/lib/retrieval/snippet";
import { z } from "zod";
import { context } from "@/lib/memory/service";
import { parseTimeTravel } from "@/lib/memory/asof";
import { search } from "@/lib/retrieval/search";
import { answer, type AssistantAnswer, type SourceRef } from "./answer";

const askSchema = z.object({
  question: z.string().trim().min(2).max(1000),
  mode: z.enum(["recorded", "valid"]).optional(),
  at: z.string().max(10).optional(),
  conversationId: z.string().uuid().optional(),
});

export async function askAction(input: z.input<typeof askSchema>): Promise<AssistantAnswer | { status: "invalid" }> {
  const parsed = askSchema.safeParse(input);
  if (!parsed.success) return { status: "invalid" };
  const ctx = await context();
  return answer(ctx, parsed.data.question, parseTimeTravel(parsed.data), parsed.data.conversationId);
}

const searchSchema = z.object({
  query: z.string().trim().min(1).max(300),
  mode: z.enum(["recorded", "valid"]).optional(),
  at: z.string().max(10).optional(),
});

export type SearchHit = SourceRef & { snippet: string; kind: string | null };

export async function searchAction(
  input: z.input<typeof searchSchema>,
): Promise<{ hits: SearchHit[]; semantic: boolean; indexGap: number } | { status: "invalid" | "retrieval_failed" }> {
  const parsed = searchSchema.safeParse(input);
  if (!parsed.success) return { status: "invalid" };
  const ctx = await context();
  let found: Awaited<ReturnType<typeof search>>;
  try {
    found = await search(ctx, parsed.data.query, parseTimeTravel(parsed.data).asOf, { limit: 12 });
  } catch {
    return { status: "retrieval_failed" };
  }
  const { items, semantic, indexGap } = found;
  // The kind names what the result is; the excerpt shows the words around the match, not the whole memory.
  const memoryIds = [...new Set(items.map((i) => i.memoryId).filter((x): x is string => Boolean(x)))];
  const kinds = new Map<string, string>();
  if (memoryIds.length) {
    const { data } = await ctx.db.from("memories").select("id, kind").in("id", memoryIds);
    for (const m of data ?? []) kinds.set(m.id, m.kind);
  }
  return {
    semantic,
    indexGap,
    hits: items.map((i) => ({
      type: i.ref.type, id: i.ref.id, memoryId: i.memoryId, sourceId: i.sourceId, title: i.title, via: i.via,
      kind: i.ref.type === "version" && i.memoryId ? (kinds.get(i.memoryId) ?? null) : null,
      snippet: excerpt(i.text, parsed.data.query),
    })),
  };
}

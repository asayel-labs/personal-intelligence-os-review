import "server-only";
import { z } from "zod";
import { AiError } from "@/lib/ai/errors";
import { MODELS } from "@/lib/ai/config";
import { llmConfigured, structured } from "@/lib/ai/llm";
import { UNTRUSTED_RULES, nonce, wrapUntrusted } from "@/lib/ai/untrusted";
import type { Ctx } from "@/lib/memory/service";
import { checkShape } from "./shape-check";
import type { Draft } from "./answer";

/**
 * The one place this feature may use a model: a free-text answer about an existing item is
 * merged into that item's text, so the owner approves one clean version instead of an appended line.
 * One fast call, only with AI on, never for a private item. The result must stay inside the words the
 * owner already wrote (checkShape); anything else, or any failure, keeps the version written by code.
 */
const schema = z.object({ title: z.string(), content: z.string() });

const SYSTEM = [
  "You update one item of a personal knowledge base with the owner's answer to a question about it.",
  UNTRUSTED_RULES,
  "Write the item as it reads after the answer: a short title, and one to three sentences of content, in the language of the item.",
  "Use only what the item and the answer say. Keep every name, number and date exactly as written. Add nothing, explain nothing, and do not drop a detail that is still true.",
].join("\n");

export async function shapeAnswer(ctx: Ctx, draft: Draft, item: { title: string; content: string }, question: string, answer: string): Promise<Draft> {
  if (draft.type !== "version" || !llmConfigured(ctx.user.id)) return draft;
  const n = nonce();
  try {
    const { data } = await structured({
      db: ctx.db, userId: ctx.user.id, kind: "extraction", model: MODELS.fast, system: SYSTEM, schema, maxTokens: 700, timeoutMs: 20_000,
      prompt: [
        "Item:", wrapUntrusted(`${item.title}\n${item.content}`, "item", n),
        "Question:", wrapUntrusted(question, "question", n),
        "Answer:", wrapUntrusted(answer, "answer", n),
      ].join("\n\n"),
    });
    return checkShape(data, item, answer) ? { ...draft, payload: { ...draft.payload, title: data.title.trim(), content: data.content.trim() } } : draft;
  } catch (e) {
    if (!(e instanceof AiError)) throw e;
    return draft;
  }
}

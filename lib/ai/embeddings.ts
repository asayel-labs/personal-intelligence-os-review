import "server-only";
import type { ServerClient } from "@/lib/supabase/server";
import { EMBEDDING_DIM, MODELS } from "./config";
import { AiError } from "./errors";
import { assertWithinLimit, logUsage } from "./usage";
import { paidAiAllowed } from "./mode";
import { assertNoPrivate } from "./privacy";

const MAX_INPUT_CHARS = 24_000; // well under the model's 8k-token input limit for mixed AR/EN text

export function embeddingsConfigured(userId?: string) {
  // Embeddings are a paid call too: off in Free Mode; search falls back to keywords.
  return paidAiAllowed(process.env, userId);
}

/** pgvector literal for supabase-js ("[0.1,0.2,…]"). */
export function toVectorLiteral(v: number[]): string {
  return `[${v.join(",")}]`;
}

/**
 * Embeds texts with OpenAI. Server-only; 20 s timeout; usage logged without content.
 * Behind an authenticating proxy the key can be injected by the network proxy, so OPENAI_API_KEY holds a
 * placeholder there; in deployment it is a server env var.
 */
export async function embed(db: ServerClient, userId: string, texts: string[]): Promise<number[][]> {
  const key = process.env.OPENAI_API_KEY;
  if (!key || !paidAiAllowed(process.env, userId)) throw new AiError("unavailable", "paid AI is off (free mode) or not configured");
  if (texts.length === 0) return [];
  await assertNoPrivate(db, texts); // Private items are never embedded by the provider
  await assertWithinLimit(db, "embedding", 1, {
    model: MODELS.embedding,
    tokensIn: Math.ceil(texts.reduce((n, t) => n + Math.min(t.length, MAX_INPUT_CHARS), 0) / 2),
    tokensOut: 0,
  });
  const input = texts.map((t) => t.slice(0, MAX_INPUT_CHARS));
  const started = Date.now();
  let res: Response;
  try {
    res = await fetch("https://api.openai.com/v1/embeddings", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model: MODELS.embedding, input }),
      signal: AbortSignal.timeout(20_000),
    });
  } catch (e) {
    throw new AiError(e instanceof DOMException && e.name === "TimeoutError" ? "timeout" : "upstream", "embedding request failed");
  }
  if (res.status === 429) throw new AiError("rate_limited", "embedding provider rate limit");
  if (!res.ok) throw new AiError("upstream", `embedding provider returned ${res.status}`);
  const body = (await res.json()) as { data?: { index: number; embedding: number[] }[]; usage?: { total_tokens?: number } };
  const rows = [...(body.data ?? [])].sort((a, b) => a.index - b.index).map((d) => d.embedding);
  if (rows.length !== texts.length || rows.some((r) => r.length !== EMBEDDING_DIM)) {
    throw new AiError("invalid_output", "unexpected embedding shape");
  }
  await logUsage(db, userId, { kind: "embedding", model: MODELS.embedding, tokensIn: body.usage?.total_tokens ?? 0, tokensOut: 0, latencyMs: Date.now() - started });
  return rows;
}

import "server-only";
import type { z } from "zod";
import type { ServerClient } from "@/lib/supabase/server";
import type { UsageKind } from "./config";
import { AiError } from "./errors";
import { assertWithinLimit, logUsage } from "./usage";
import { estimateCallTokens } from "./budget";
import { strictJsonSchema } from "./schema";
import { normalizeNulls } from "./schema-normalize";
import { paidAiAllowed } from "./mode";
import { assertNoPrivate } from "./privacy";

/**
 * Structured generation through OpenAI, the only provider, opt-in per deployment.
 * Fails closed: refusal, truncation, timeout or schema mismatch raise AiError and nothing derived
 * from the call is stored as knowledge.
 */
export function llmConfigured(userId?: string) {
  // Free Mode reports the model as unavailable, so every caller takes its non-AI path.
  return paidAiAllowed(process.env, userId);
}

export type StructuredCall<S extends z.ZodType> = {
  db: ServerClient;
  userId: string;
  kind: UsageKind;
  model: string;
  system: string;
  prompt: string;
  schema: S;
  /** Visible-output token cap; reasoning tokens get their own bounded allowance on top. */
  maxTokens: number;
  effort?: "low" | "medium" | "high";
  timeoutMs?: number;
  /** Groups calls that share a long prompt prefix so the provider can reuse its prompt cache (opaque, no content). */
  cacheKey?: string;
};

type OpenAIResponse = {
  status?: string;
  incomplete_details?: { reason?: string } | null;
  output?: { type: string; content?: { type: string; text?: string; refusal?: string }[] }[];
  usage?: { input_tokens?: number; output_tokens?: number; input_tokens_details?: { cached_tokens?: number } };
  error?: { message?: string } | null;
};

const REASONING_ALLOWANCE = { low: 2048, medium: 6144, high: 12288 } as const;

async function callOpenAI(call: StructuredCall<z.ZodType>, attempt = 0): Promise<OpenAIResponse> {
  const key = process.env.OPENAI_API_KEY;
  // Second guard at the network boundary: no paid request leaves the server in Free Mode.
  if (!key || !paidAiAllowed(process.env, call.userId)) throw new AiError("unavailable", "paid AI is off (free mode) or not configured");
  const effort = call.effort ?? "low";
  const body = {
    model: call.model,
    instructions: call.system,
    input: [{ role: "user", content: call.prompt }],
    reasoning: { effort },
    max_output_tokens: call.maxTokens + REASONING_ALLOWANCE[effort],
    store: false, // do not retain prompts/outputs for later retrieval on the provider side
    text: { format: { type: "json_schema", name: "output", schema: strictJsonSchema(call.schema), strict: true } },
    ...(call.cacheKey ? { prompt_cache_key: call.cacheKey } : {}),
  };
  let res: Response;
  try {
    res = await fetch("https://api.openai.com/v1/responses", {
      method: "POST",
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(call.timeoutMs ?? 60_000),
    });
  } catch (e) {
    if (e instanceof DOMException && e.name === "TimeoutError") throw new AiError("timeout", "model call timed out");
    if (attempt === 0) return callOpenAI(call, 1); // one retry on connection errors (ARCHITECTURE §11)
    throw new AiError("upstream", "model provider unreachable");
  }
  if ((res.status === 429 || res.status >= 500) && attempt === 0) {
    await new Promise((r) => setTimeout(r, 800));
    return callOpenAI(call, 1);
  }
  if (res.status === 429) throw new AiError("rate_limited", "model provider rate limit");
  if (res.status === 401 || res.status === 403) throw new AiError("unavailable", "model provider rejected the key");
  if (!res.ok) throw new AiError("upstream", `model provider error ${res.status}`);
  return (await res.json()) as OpenAIResponse;
}

type Generated = { text: string | undefined; tokensIn: number; tokensOut: number; cachedIn: number; usage: { tokensIn: number; tokensOut: number } };

/** One provider call → raw text + usage (logged here, counts only). Fails closed on refusal/truncation. */
async function generate(call: StructuredCall<z.ZodType>, started: number): Promise<Generated> {
  const response = await callOpenAI(call);
  const tokensIn = response.usage?.input_tokens ?? 0;
  const tokensOut = response.usage?.output_tokens ?? 0;
  const cachedIn = response.usage?.input_tokens_details?.cached_tokens ?? 0; // part of tokensIn, billed at the cached rate
  await logUsage(call.db, call.userId, { kind: call.kind, model: call.model, tokensIn, tokensOut, latencyMs: Date.now() - started });
  const usage = { tokensIn, tokensOut };
  const message = response.output?.find((o) => o.type === "message");
  if (message?.content?.some((c) => c.type === "refusal")) throw new AiError("refused", "the model declined this request", usage);
  if (response.status === "incomplete") throw new AiError("invalid_output", `model output incomplete (${response.incomplete_details?.reason ?? "unknown"})`, usage);
  return { text: message?.content?.find((c) => c.type === "output_text")?.text, tokensIn, tokensOut, cachedIn, usage };
}

export async function structured<S extends z.ZodType>(
  call: StructuredCall<S>,
): Promise<{ data: z.infer<S>; tokensIn: number; tokensOut: number; cachedIn: number }> {
  if (!llmConfigured(call.userId)) throw new AiError("unavailable", "the AI provider is not configured");
  // The exact text that would leave the server: refused if it carries a private item.
  await assertNoPrivate(call.db, [call.system, call.prompt]);
  await assertWithinLimit(call.db, call.kind, 1, {
    model: call.model,
    tokensIn: estimateCallTokens(call.system.length + call.prompt.length, 0),
    tokensOut: call.maxTokens + REASONING_ALLOWANCE[call.effort ?? "low"],
  });
  const started = Date.now();
  const { text, tokensIn, tokensOut, cachedIn, usage } = await generate(call as StructuredCall<z.ZodType>, started);
  if (!text) throw new AiError("invalid_output", "model returned no output", usage);
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new AiError("invalid_output", "model output was not valid JSON", usage);
  }
  const parsed = call.schema.safeParse(normalizeNulls(call.schema, raw));
  if (!parsed.success) {
    // Paths and issue codes only (never content) so failures are diagnosable from logs.
    const where = parsed.error.issues.slice(0, 5).map((i) => `${i.path.join(".")}:${i.code}`).join(", ");
    throw new AiError("invalid_output", `model output failed validation (${where})`, usage);
  }
  return { data: parsed.data, tokensIn, tokensOut, cachedIn };
}

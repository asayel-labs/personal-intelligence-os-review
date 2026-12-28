import "server-only";
import type { Ctx } from "@/lib/memory/service";
import type { TimeTravel } from "@/lib/memory/asof";
import { search, type EvidenceItem } from "@/lib/retrieval/search";
import { structured, llmConfigured } from "@/lib/ai/llm";
import { MODELS } from "@/lib/ai/config";
import { AiError, type AiFailure } from "@/lib/ai/errors";
import { dateFacts, sameStanding, utcDay } from "@/lib/ai/dates";
import { nonce, UNTRUSTED_RULES, wrapUntrusted } from "@/lib/ai/untrusted";
import type { CheckedClaim } from "@/lib/evidence/types";
import { answerModelSchema, handleOf, resolveHandles, supportSchema, trimAbstention } from "./schemas";
import { applySupport, combineVerdict, validateClaims } from "@/lib/evidence/validate";
import { assumptionLine } from "@/lib/evidence/present";
import { loadCitedRecords } from "@/lib/evidence/records";
import { ANSWER_RULES_SINCE, REUSE_LOOKBACK_MESSAGES, normQuestion, reusableClaims, sameAsOf, sameRetrieval } from "./reuse";
import { ANSWER_PLAN, MODE_HINT, questionMode } from "./mode";

export type SourceRef = { type: "version" | "chunk"; id: string; memoryId: string | null; sourceId: string | null; title: string; via?: EvidenceItem["via"] };

export type AssistantAnswer =
  | { status: "answered"; conversationId: string; claims: CheckedClaim[]; sources: SourceRef[]; semantic: boolean; supportChecked: boolean; reused?: boolean; indexGap: number }
  /** Retrieval worked and found nothing. `indexGap` > 0: part of the knowledge cannot be found by meaning yet. */
  | { status: "no_evidence"; conversationId: string | null; indexGap: number }
  | { status: "ai_unavailable"; sources: SourceRef[]; semantic: boolean }
  /** Retrieval itself failed: says nothing about what the knowledge contains. */
  | { status: "retrieval_failed" }
  | { status: "failed"; reason: AiFailure };

const SYSTEM = [
  "You are her thinking partner over her own personal knowledge base. You understand what she means, not only her words (Modern Standard Arabic, Saudi colloquial, English), and you connect her experience, skills, goals and decisions. Use ONLY the evidence items provided as knowledge about her.",
  "She is a woman: in Arabic, always address her in the feminine second person (أنتِ، لديكِ، تميلين).",
  UNTRUSTED_RULES,
  "Return a list of claims. Cite evidence items by their handle (ref: \"E3\"). Each claim has a kind:",
  "- fact: stated directly in an evidence item. MUST cite that item with a quote copied character-for-character from it (a short exact span, not a paraphrase).",
  "- inference: a conclusion you reach by combining items or following a graph link (the item's 'via' line explains the link). Cite every item it rests on; quotes optional.",
  "- estimate: an approximate value she asked you to estimate (a range is better than a point). Cite the items whose facts it rests on and put in 'assumptions' the short assumptions that bridge them to the estimate.",
  "- recommendation: advice or your opinion, grounded in the cited items (her goals, skills, experience, decisions). Cite them; add 'assumptions' only if it needs one.",
  "- assumption: something her own notes assume without support. Cite the item that states it.",
  "- conflict: two items disagree. Cite both.",
  "- outdated: an item that was believed earlier but has a newer version. Cite it.",
  "- missing: the evidence lacks what is needed. No citations.",
  "- uncertain: weak or ambiguous evidence.",
  "Write each assumption as a plain short clause (not 'I assume that…').",
  "Facts about her come only from the items: never invent handles, quotes or events. General world knowledge (a typical age at a degree, what a role usually involves) may appear only inside assumptions, never as a cited fact. Never state numeric confidence or percentages.",
  "Reasoning is welcome: when she asks for analysis, an estimate or your opinion, give it, kept apart from facts by its kind. Do not refuse because no item states the answer word for word. Abstain only when no item bears on the question at all.",
  "When her notes do not hold the answer: a single 'missing' claim of one short sentence naming exactly what is not recorded, then stop. Do not add that you therefore cannot answer, what her notes are about instead, or any general remark.",
  "When they hold part of it: answer that part first, as fully as the question deserves, then at most one 'missing' claim, last, naming the one specific thing (a number, a date, a reply) that would settle the rest, and only if it would change the answer.",
  "Padding is any sentence that could go without losing a fact, a reason, a consequence or a limit: restating the question, guessing what she meant ('if you mean…'), repeating a point in other words, saying things are unclear without naming what is missing. Leave it out. This limits filler, not depth: in analysis keep every point that adds a cause, a tension, a consequence or a change over time.",
  "Style: answer like a perceptive friend who knows her notes: natural, direct, brief; not a report. The FIRST claim answers the question in one or two sentences, with no label or preamble (never open with words like 'نبذتك:' or 'تقديري الحالي:'). Then at most four short points, each adding something the first claim does not say; never repeat the first claim or one another, and give no points when the first claim is enough. When several items say the same thing, make ONE claim and cite all of them. At most two sentences per claim.",
  "Coherence: the answer is one connected reading, not a list of facts. The first claim gives the answer; each later point says how it bears on that answer (why, what it means for her, or what changed), and anything that does not bear on the question is left out.",
  "Time: when an item was true only until a date, or a newer version replaced it, say so with its date (\"until March 2026\", \"since October\"); never present the past as current or a passed date as still ahead, and never present a later change as already known at an earlier date.",
  "Words: plain everyday language. Never mention items, handles, versions, evidence, the knowledge base or the system itself; speak about her life and her notes.",
  "Plain text. You may mark one or two key words with **bold**; no headings, no lists, no links inside a claim (the interface builds the layout).",
  "Write in the language of the question; a question in Saudi colloquial Arabic is answered in clear, natural Modern Standard Arabic.",
].join("\n");

/** What the answer prompt carries of each item: direct hits keep more text than neighbours. */
const itemText = (it: EvidenceItem) => it.text.slice(0, it.via ? 800 : 1600);
const itemTexts = (items: EvidenceItem[]) => items.map((it) => `${it.title}\n${itemText(it)}`);

function evidencePack(items: EvidenceItem[], tag: string, asOfNote: string) {
  // Items are named by short handles (E1, E2 …), never by UUID: the model cites handles and code maps
  // them back. A graph neighbour names the item it was reached from by handle when it is in the pack.
  const handleByMemory = new Map<string, string>();
  items.forEach((it, i) => { if (it.memoryId && !handleByMemory.has(it.memoryId)) handleByMemory.set(it.memoryId, handleOf(i)); });
  const blocks = items.map((it, i) => {
    // Handles and relation names are ours; titles, link reasons and text come from user documents or
    // AI extraction, so all of them stay inside the untrusted boundary.
    const head = `item ${handleOf(i)} — ${it.ref.type === "version" ? "memory" : "source excerpt"}`;
    const from = it.via ? handleByMemory.get(it.via.fromMemoryId) ?? "another memory" : "";
    const via = !it.via ? ""
      : it.via.kind === "link" ? `\nvia: linked (${it.via.relation}) from ${from}; the link's stated reason is inside the item`
      : `\nvia: provenance — connected as evidence to ${from}; the cited quote is inside the item`;
    const reason = it.via ? `${it.via.kind === "link" ? "link reason" : "cited quote"}: ${it.via.reason.slice(0, 300)}` : null;
    const body = [`title: ${it.title.slice(0, 200)}`, reason, itemText(it)].filter(Boolean).join("\n");
    return `${head}${via}\n${wrapUntrusted(body, "evidence", tag)}`;
  });
  return `${asOfNote}\n\n${blocks.join("\n\n")}`;
}

/**
 * Evidence-mode answer (ARCHITECTURE §6): retrieval honours the as-of point in SQL;
 * the model may only cite retrieved ids; layer 1 validates every citation deterministically;
 * layer 2 (AI support check) can only downgrade. Persisted with tracked references so deleting
 * a cited memory/source redacts this message.
 */
export async function answer(ctx: Ctx, question: string, tt: TimeTravel, conversationId?: string): Promise<AssistantAnswer> {
  // With paid AI on, the items go to the model: private ones are dropped in retrieval.
  // What the question asks for (fact, estimate, analysis, advice) is read in code, zero tokens.
  const mode = questionMode(question);
  const plan = ANSWER_PLAN[mode];
  let found: Awaited<ReturnType<typeof search>>;
  try {
    found = await search(ctx, question, tt.asOf, { limit: 8, forAi: llmConfigured(ctx.user.id), selfFallback: mode !== "lookup" });
  } catch {
    return { status: "retrieval_failed" };
  }
  const { items, semantic, indexGap } = found;
  const sources: SourceRef[] = items.map((i) => ({ type: i.ref.type, id: i.ref.id, memoryId: i.memoryId, sourceId: i.sourceId, title: i.title, via: i.via }));

  if (!llmConfigured(ctx.user.id)) return { status: "ai_unavailable", sources, semantic };
  if (items.length === 0) {
    const conv = await persist(ctx, question, tt, conversationId, null, []);
    return { status: "no_evidence", conversationId: conv, indexGap };
  }

  // Same question, same as-of point, same evidence: the earlier checked answer is reused (no call).
  const earlier = await reusableAnswer(ctx, question, tt, sources, itemTexts(items));
  if (earlier) {
    const conv = await persist(ctx, question, tt, conversationId, earlier, sources);
    return { status: "answered", conversationId: conv, claims: earlier, sources, semantic, supportChecked: true, reused: true, indexGap };
  }

  const tag = nonce();
  const asOfNote = tt.at
    ? tt.mode === "recorded"
      ? `Time travel: answer as the user's knowledge stood when recorded on ${tt.at}. Items reflect only what was recorded by then.`
      : `Time travel: answer about what was true on ${tt.at}, according to what the user knows now.`
    : "Answer about the present.";

  // Where each written date stands is computed, for the answer and for its check.
  const dates = dateFacts([question, ...itemTexts(items)], tt.at ?? utcDay(new Date()), tt.at !== null);

  let checked: CheckedClaim[];
  try {
    const { data } = await structured({
      db: ctx.db, userId: ctx.user.id, kind: "assistant", model: plan.tier === "fast" ? MODELS.fast : MODELS.reasoning, system: SYSTEM,
      prompt: `${evidencePack(items, tag, asOfNote)}\n\n${dates}\n\n${MODE_HINT[mode]}\n\nQuestion (from the user):\n${wrapUntrusted(question, "question", tag)}`,
      schema: answerModelSchema, maxTokens: plan.maxTokens, effort: plan.effort, cacheKey: "assistant-answer",
    });
    // Handles map only to items retrieval actually returned (the model cannot widen the pack).
    const claims = trimAbstention(resolveHandles(data.claims, items.map((i) => i.ref)));
    const records = await loadCitedRecords(ctx.db, claims, tt.asOf.sys);
    checked = validateClaims(claims, records);
  } catch (e) {
    if (e instanceof AiError) return { status: "failed", reason: e.reason };
    throw e;
  }

  let supportChecked = false;
  try {
    checked = await supportCheck(ctx, checked, tag, { given: [dates] });
    supportChecked = true;
  } catch {
    checked = checked.map((c) => ({ ...c, support: "unchecked" as const }));
  }

  const conv = await persist(ctx, question, tt, conversationId, checked, sources);
  return { status: "answered", conversationId: conv, claims: checked, sources, semantic, supportChecked, indexGap };
}

/**
 * Layer 2: one bounded call judging every (claim, valid citations) pair. Exported so the
 * evaluation route (set E2) measures this exact judge, prompt and downgrade rule.
 */
export async function supportCheck(
  ctx: Ctx, claims: CheckedClaim[], tag: string,
  /** Dream: a stricter rule, findings computed by code that count as given, and token accounting. */
  opts: { rule?: string; given?: string[]; onTokens?: (n: number) => void } = {},
): Promise<CheckedClaim[]> {
  const targets = claims.map((c, i) => ({ c, i })).filter(({ c }) => c.kind !== "missing" && c.citations.some((x) => x.ok));
  if (targets.length === 0) return claims;
  const records = await loadCitedRecords(ctx.db, targets.map(({ c }) => ({ ...c, citations: c.citations.filter((x) => x.ok) })));
  const prompt = targets
    .map(({ c, i }) => {
      const texts = c.citations.filter((x) => x.ok).map((x) => wrapUntrusted((records.get(`${x.type}:${x.id}`)?.text ?? "").slice(0, 3000), "cited", tag));
      const assumed = assumptionLine(c.assumptions);
      return `claim ${i} (${c.kind}): ${wrapUntrusted(c.text, "claim", tag)}${assumed ? `\nstated assumptions: ${wrapUntrusted(assumed, "assumptions", tag)}` : ""}\ncited text:\n${texts.join("\n")}`;
    })
    .join("\n\n");
  // Grounds and logic are judged separately, so a reasoned claim is not required to find its
  // own conclusion in its sources; the fast tier judges this (the smallest tier judged conclusions).
  const given = opts.given?.length ? `Also given as true (computed from her records), for every claim:\n${wrapUntrusted(opts.given.join("\n"), "given", tag)}\n\n` : "";
  const { data, tokensIn, tokensOut } = await structured({
    db: ctx.db, userId: ctx.user.id, kind: "support_check", model: MODELS.fast, system: opts.rule ? `${SUPPORT_SYSTEM}\n${opts.rule}` : SUPPORT_SYSTEM,
    prompt: `${given}${prompt}`, schema: supportSchema, maxTokens: 1500, effort: "low", cacheKey: "assistant-support",
  });
  opts.onTokens?.(tokensIn + tokensOut);
  const verdicts = new Map(data.verdicts.map((v) => [v.claim, v]));
  return claims.map((c, i) => {
    const v = verdicts.get(i);
    if (!v) return { ...c, support: c.kind === "missing" ? undefined : "unchecked" };
    return applySupport(c, combineVerdict(c.kind, v.grounds, v.follows));
  });
}

const SUPPORT_SYSTEM = [
  UNTRUSTED_RULES,
  "For each claim you get its kind, its text, its stated assumptions (if any) and the text it cites. Answer two separate questions:",
  "grounds — are the facts the claim takes from the cited text stated there? supports: all of them; partial: some; does_not_support: none, or the cited text contradicts them. For a 'fact', the fact itself must be stated.",
  "follows — for an 'inference', 'estimate' or 'recommendation', the conclusion, the estimate or the advice is reasoning added on top of those facts and is NOT expected to appear in the cited text. true if a careful person could reasonably reach it from those facts plus the stated assumptions and it contradicts nothing in the cited text; false if it contradicts the text or needs facts that are neither cited nor assumed. For any other kind answer true.",
  "Judge facts about the user only from the cited text. General knowledge may be used only to judge whether a stated assumption is reasonable.",
].join("\n");

/** An earlier assistant answer that may be shown again without a model call (rules in ./reuse). */
async function reusableAnswer(ctx: Ctx, question: string, tt: TimeTravel, sources: SourceRef[], texts: string[]): Promise<CheckedClaim[] | null> {
  const q = normQuestion(question);
  const { data: asked } = await ctx.db
    .from("messages")
    .select("conversation_id, content, created_at")
    .eq("role", "user")
    .is("redacted_at", null)
    .order("created_at", { ascending: false })
    .limit(REUSE_LOOKBACK_MESSAGES);
  const matches = (asked ?? []).filter((m) => m.content && normQuestion(m.content) === q).slice(0, 3);
  if (!matches.length) return null;
  const [{ data: convs }, { data: lastFrom }, { data: lastTo }] = await Promise.all([
    ctx.db.from("conversations").select("id, as_of_sys, as_of_valid").in("id", [...new Set(matches.map((m) => m.conversation_id))]),
    ctx.db.from("memory_links").select("sys_from").order("sys_from", { ascending: false }).limit(1),
    ctx.db.from("memory_links").select("sys_to").not("sys_to", "is", null).order("sys_to", { ascending: false }).limit(1),
  ]);
  const linkChange = Math.max(Date.parse(lastFrom?.[0]?.sys_from ?? "") || 0, Date.parse(lastTo?.[0]?.sys_to ?? "") || 0);
  const current = sources.map((s) => ({ type: s.type, id: s.id }));
  for (const m of matches) {
    const conv = (convs ?? []).find((c) => c.id === m.conversation_id);
    if (!conv || !sameAsOf(conv, tt.asOf)) continue;
    const { data: reply } = await ctx.db
      .from("messages")
      .select("claims, retrieval, created_at, redacted_at")
      .eq("conversation_id", m.conversation_id)
      .eq("role", "assistant")
      .gte("created_at", m.created_at)
      .order("created_at", { ascending: true })
      .limit(1)
      .maybeSingle();
    // Answers written under earlier answer rules (which abstained more) are not shown again.
    if (!reply || reply.redacted_at || Date.parse(reply.created_at) <= linkChange || Date.parse(reply.created_at) < Date.parse(ANSWER_RULES_SINCE)) continue;
    if (!sameRetrieval(reply.retrieval, current)) continue;
    // Written before a deadline and asked again after it: the same notes no longer mean the same.
    if (!tt.at && !sameStanding([question, ...texts], utcDay(reply.created_at), utcDay(new Date()))) continue;
    const claims = reusableClaims(reply.claims);
    if (claims) return claims;
  }
  return null;
}

async function persist(ctx: Ctx, question: string, tt: TimeTravel, conversationId: string | undefined, claims: CheckedClaim[] | null, sources: SourceRef[]): Promise<string> {
  let convId = conversationId;
  if (convId) {
    const { data } = await ctx.db.from("conversations").select("id").eq("id", convId).maybeSingle();
    if (!data) convId = undefined;
  }
  if (!convId) {
    const { data, error } = await ctx.db
      .from("conversations")
      .insert({ user_id: ctx.user.id, title: question.slice(0, 200), as_of_sys: tt.asOf.sys ?? null, as_of_valid: tt.asOf.valid ?? null })
      .select("id")
      .single();
    if (error || !data) throw new Error("could not save the conversation");
    convId = data.id;
  }
  await ctx.db.from("messages").insert({ user_id: ctx.user.id, conversation_id: convId, role: "user", content: question });
  const text = claims ? claims.map((c) => c.text).join("\n") : "";
  const { data: msg } = await ctx.db
    .from("messages")
    .insert({
      user_id: ctx.user.id, conversation_id: convId, role: "assistant", content: text || "—",
      claims: claims ?? [],
      retrieval: sources.map((s) => ({ type: s.type, id: s.id })),
    })
    .select("id")
    .single();
  // Evidence rows for valid citations: deletion of a cited item redacts this message.
  if (msg && claims) {
    const rows = claims.flatMap((c) =>
      c.citations.filter((x) => x.ok).map((x) => ({
        user_id: ctx.user.id, subject_message_id: msg.id,
        cited_version_id: x.type === "version" ? x.id : null, cited_chunk_id: x.type === "chunk" ? x.id : null,
        quote: x.quote ?? null, stance: "supports" as const,
      })),
    );
    if (rows.length) await ctx.db.from("evidence").insert(rows);
  }
  return convId;
}

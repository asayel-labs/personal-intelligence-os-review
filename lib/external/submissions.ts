// What an outside tool sent, read by code. Pure. The tool's word is not proof: what the owner said is
// kept as "relayed by the tool", and what the tool concluded is kept as its inference, never as a fact.
import { jaccard, normalize, numbers, sameSet, tokens } from "../evolution/text.ts";
import { decide, sameWords, type Current, type Decision } from "../connectors/reconcile.ts";
import { cleanText, dayText, isSensitive, looksLikeSteering, oneLine, sinceOf } from "../connectors/text.ts";
import type { Statement } from "../connectors/types.ts";
import type { EpistemicStatus, McpSubmissionRow, MemoryKind } from "../supabase/types.ts";

export type Sent = Pick<McpSubmissionRow, "id" | "kind" | "title" | "content" | "basis" | "quote" | "since" | "about" | "created_at">;
export type Read = { statement: Statement; basis: "said" | "inferred"; sourceTitle: string; text: string; /** Kept closed to AI and to sharing. */ closed: boolean };

const HELD: Partial<Record<MemoryKind, EpistemicStatus>> = { goal: "plan", plan: "plan", decision: "decision", idea: "belief", belief: "belief" };

/** Nothing when it is empty or addresses an assistant instead of telling something. */
export function readSent(s: Sent, tool: string, now: string): Read | null {
  const title = oneLine(s.title, 200);
  const content = cleanText(s.content ?? "");
  const quote = oneLine(s.quote, 1000);
  if (!s.kind || !title || !content || looksLikeSteering(`${title}\n${content}\n${quote}`)) return null;
  // Said without the words that were said cannot be shown as the owner's.
  const basis = s.basis === "said" && quote.length >= 4 ? "said" : "inferred";
  const day = dayText(s.created_at);
  const first = oneLine(content.split("\n").find((l) => l.trim()), 300);
  return {
    basis, closed: isSensitive(`${title} ${content} ${quote}`),
    sourceTitle: basis === "said" ? `محادثة مع ${tool} بتاريخ ${day}` : `استنتاج ${tool} بتاريخ ${day}`,
    text: [
      `أرسله ${tool} في ${day}`,
      ...(basis === "said" ? [`كلام صاحب الحساب كما نقله ${tool}:`, quote, `صياغة ${tool}:`] : [`استنتاج ${tool}، وليس من كلام صاحب الحساب:`]),
      title, content,
    ].join("\n"),
    statement: {
      externalId: s.id, kind: s.kind, title, content, epistemic: basis === "inferred" ? "inference" : HELD[s.kind] ?? "fact",
      since: sinceOf(s.since, now), quote: basis === "said" ? quote : first,
    },
  };
}

type Words = { kind: string; title: string; content: string };
const words = (x: Words) => tokens(`${x.title}\n${x.content}`);
/** The same thing again, whatever small words changed. A different number is never the same thing. */
export const near = (a: Words, b: Words) =>
  sameWords(a, b) || (a.kind === b.kind && sameSet(numbers(`${a.title} ${a.content}`), numbers(`${b.title} ${b.content}`)) && jaccard(words(a), words(b)) >= 0.85);

/** The item this is about: the one the tool named, else one of the same kind under the same name. */
export function targetOf(s: Words, named: Current | null, existing: readonly Current[]): Current | null {
  if (named) return named;
  const mine = tokens(s.title);
  let best: Current | null = null;
  let top = 0.7;
  for (const m of existing) {
    if (m.kind !== s.kind) continue;
    const score = normalize(m.title) === normalize(s.title) ? 1 : mine.length >= 2 ? jaccard(mine, tokens(m.title)) : 0;
    if (score >= top) [best, top] = [m, score];
  }
  return best;
}

export type Outcome = { outcome: "known" | "repeat"; decision?: undefined } | { outcome: "proposed" | "change"; decision: Extract<Decision, { do: "propose" | "change" }> };
/** `earlier`: what already waits for the owner, or was refused by them. */
export function judge(s: Statement, fingerprint: string, named: Current | null, existing: readonly Current[], earlier: readonly Words[], now: string): Outcome {
  if (earlier.some((e) => near(e, s))) return { outcome: "repeat" };
  const d = decide(s, fingerprint, null, existing, now);
  if (d.do === "recognise" || d.do === "nothing") return { outcome: "known" };
  const memory = targetOf(s, named, existing);
  if (!memory) return d.do === "propose" ? { outcome: "proposed", decision: d } : { outcome: "known" };
  const c = decide(s, fingerprint, { fingerprint: "", pendingProposalId: null, rejected: false, removed: false, memory }, existing, now);
  // Other words for the same facts are not worth the owner's time, unless the tool says that it corrects the item.
  if (c.do !== "change" || (c.type === "correct" && !named)) return { outcome: "known" };
  return { outcome: "change", decision: c };
}

// What an outside tool receives. Pure: shapes, search terms and dates; no AI.
import { z } from "zod";
import { maskSecrets } from "../ingest/chatgpt.ts";
import { parseTimeTravel } from "../memory/asof.ts";
import { selfIntent } from "../retrieval/intent.ts";
import { searchNorm } from "../retrieval/glossary.ts";
import { lexicalQuery, meaningfulWords } from "../retrieval/query.ts";
import type { Json, MemoryKind } from "../supabase/types.ts";

export const KINDS = ["person", "project", "skill", "goal", "decision", "idea", "document", "fact", "belief", "plan", "memory", "interest", "preference", "lesson"] as const satisfies readonly MemoryKind[];

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine((d) => parseTimeTravel({ at: d }).at !== null, "not a real date");
export const asOfInput = {
  as_of: day.optional().describe("YYYY-MM-DD. Answer as of the end of this day (UTC). Leave out for now."),
  as_of_mode: z.enum(["recorded", "valid"]).optional().describe("recorded (default): what the owner had written down by that day. valid: what was true on that day, as known now."),
};
export const searchInput = z.object({
  query: z.string().trim().min(1).max(500).describe("Words to look for. The owner writes in Arabic and in English: use the words they would have written, and try the other language too. Questions such as 'my goals' or 'ما مهاراتي' also work."),
  kinds: z.array(z.enum(KINDS)).max(14).optional().describe("Only these kinds."),
  limit: z.number().int().min(1).max(20).optional(),
  ...asOfInput,
});
export const fetchInput = z.object({ id: z.string().uuid().describe("An id returned by search."), ...asOfInput });
export const changesInput = z.object({
  from: day.describe("First day, YYYY-MM-DD."),
  to: day.describe("Last day, YYYY-MM-DD."),
  limit: z.number().int().min(1).max(50).optional(),
}).refine((x) => x.from <= x.to, "from must not be after to");

/** What a tool may suggest. Whose words they are must be said; the owner decides about each one. */
export const proposeInput = z.object({
  items: z.array(z.object({
    kind: z.enum(KINDS),
    title: z.string().trim().min(1).max(200).describe("Short and specific, in the language the person used."),
    content: z.string().trim().min(1).max(2000).describe("One piece of knowledge that makes sense without the conversation."),
    basis: z.enum(["said", "inferred"]).describe("said: the person stated it themselves. inferred: your own conclusion. When in doubt, inferred."),
    quote: z.string().trim().min(1).max(1000).optional().describe("The person's exact words. Required when basis is said; never your own words."),
    since: day.optional().describe("YYYY-MM-DD. When it became true, if the person said so."),
    about: z.string().uuid().optional().describe("The id of an item from search that this updates or corrects."),
  })).min(1).max(10),
});
export const proposeOutput = z.object({ received: z.number() });

const item = z.object({
  id: z.string(), title: z.string(), url: z.string(), kind: z.string(),
  certainty: z.string().describe("How the owner holds it: fact, belief, plan, decision, assumption, question or inference."),
  valid_from: z.string(), valid_to: z.string().nullable(), recorded_at: z.string(),
});
export const searchOutput = z.object({ results: z.array(item.extend({ snippet: z.string() })),
  more: z.array(z.object({ id: z.string(), kind: z.string(), title: z.string(), url: z.string() })).optional()
    .describe("Titles of other shared items, newest first. They were not among the best word matches, but one may answer the question; fetch it if its title fits."),
  more_total: z.number().optional().describe("How many other shared items there are. Above 40, use kinds or other words to reach the rest."),
});
export const fetchOutput = z.object({
  id: z.string(), title: z.string(), text: z.string(), url: z.string(),
  metadata: z.object({ kind: z.string(), certainty: z.string(), valid_from: z.string(), valid_to: z.string().nullable(), recorded_at: z.string() }),
  related: z.array(z.object({ id: z.string(), title: z.string(), relation: z.string(), direction: z.string(), reason: z.string().nullable() })),
  contradicts: z.array(z.object({ id: z.string(), title: z.string() })),
  evidence: z.array(z.object({ quote: z.string().nullable(), stance: z.string(), source: z.string(), source_type: z.string(), added_at: z.string(), url: z.string().nullish(), id: z.string().optional() })).optional()
    .describe("Exact quotes from the owner's sources. An empty list means that no source is recorded or shared."),
  history: z.array(z.object({ change: z.string(), title: z.string(), content: z.string(), valid_from: z.string(), valid_to: z.string().nullable(), recorded_at: z.string(), replaced_at: z.string().nullable(), reason: z.string().nullable() })).optional(),
});
export const changesOutput = z.object({ changes: z.array(item.extend({ change: z.string(), content: z.string(), before: z.string().nullable(), reason: z.string().nullable() })) });

// Kinds that a question names in passing ("ما قراري بخصوص …", "any ideas about …"). Compared after normalisation.
const NAMED: [RegExp, MemoryKind[]][] = [
  [/^(مشروع|مشاريع|project)/, ["project"]], [/^(هدف|اهداف|goal)/, ["goal"]], [/^(قرار|قرر|decision|decide)/, ["decision"]],
  [/^(فكر[ههت]|افكار|idea)/, ["idea"]], [/^(خطه|خطت|خطط|موعد|مواعيد|plan|deadline)/, ["plan"]], [/^(درس|دروس|تعلمت|lesson|learn)/, ["lesson"]],
  [/^(هواي|اهتمام|فراغ|hobb|interest)/, ["interest"]], [/^(مهار|لغات|skill)/, ["skill"]], [/^(راي|اعتقد|opinion|believe)/, ["belief"]],
  [/^(وظيف|اشتغل|شغل|job|work)/, ["fact", "memory"]], [/^(من|مين|who)$/, ["person"]], [/^(افضل|تفضيل|prefer)/, ["preference"]],
];
export function namedKinds(question: string): MemoryKind[] {
  const words = searchNorm(question).split(" ");
  return [...new Set(NAMED.flatMap(([re, kinds]) => (words.some((w) => re.test(w)) ? kinds : [])))];
}

const CLITICS = ["", "و", "ب", "ل", "ا", "ي", "ت", "ن"];
/**
 * Beginnings under which other forms of the question's words are found: «رسالتي» also finds «رسالة» and «للرسالة»,
 * «تشرف» finds «يشرف». Light on purpose: attached letters come off when three letters stay. Irregular plurals and
 * synonyms are not covered; the titles returned beside the results are there for those.
 */
export function wordForms(question: string): string[] {
  const out = new Set<string>();
  for (const word of meaningfulWords(question).slice(0, 16)) {
    const w = searchNorm(word).replace(/[^\p{L}\p{N}]/gu, "");
    if (!/^[\u0621-\u064A]+$/.test(w)) {
      const en = w.replace(/(ies|ing|ed|es|s|y)$/, "");
      if (en.length >= 3) out.add(en.slice(0, 40));
      continue;
    }
    const bases = [w, w.replace(/^[وفبلكايتن](?=.{3})/, "")];
    for (const b of bases) {
      const stem = b.replace(/(?<=.{3})(تها|تهم|تنا|تي|ات|ين|ون|ها|هم|نا|يه|ه|ي|ك|ت|ا)$/, "");
      if (stem.length >= 3) for (const c of CLITICS) out.add((c + stem).slice(0, 40));
    }
  }
  return [...out].slice(0, 300);
}

export function searchArgs(i: z.infer<typeof searchInput>) {
  const { asOf } = parseTimeTravel({ mode: i.as_of_mode, at: i.as_of });
  const about = selfIntent(i.query)?.kinds ?? namedKinds(i.query);
  return { p_query: lexicalQuery(i.query), p_forms: wordForms(i.query), p_about_owner: about.length ? about : undefined, p_kinds: i.kinds?.length ? i.kinds : undefined, p_limit: i.limit ?? 10, p_sys: asOf.sys, p_valid: asOf.valid };
}
export function fetchArgs(i: z.infer<typeof fetchInput>) {
  const { asOf } = parseTimeTravel({ mode: i.as_of_mode, at: i.as_of });
  return { p_id: i.id, p_sys: asOf.sys, p_valid: asOf.valid };
}
export function changesArgs(i: z.infer<typeof changesInput>) {
  return { p_from: `${i.from}T00:00:00Z`, p_to: `${i.to}T23:59:59.999Z`, p_limit: i.limit ?? 20 };
}

type Row = Record<string, unknown> & { id: string };
const link = (origin: string, id: string) => `${origin}/ar/memories/${id}`;
export const withUrls = (origin: string, rows: Row[]) => rows.map((r) => ({ ...r, url: link(origin, r.id) }));
export const found = (origin: string, d: { results: Row[]; more?: Row[]; more_total?: number }) =>
  ({ results: withUrls(origin, d.results), ...(d.more ? { more: withUrls(origin, d.more), more_total: d.more_total } : {}) });
export function document(origin: string, r: Row) {
  const { id, title, content, kind, certainty, valid_from, valid_to, recorded_at, ...rest } = r;
  return { id, title, text: content, url: link(origin, id), metadata: { kind, certainty, valid_from, valid_to, recorded_at }, ...rest };
}

/** Credentials are masked before anything is stored; empty fields are left out. */
export function proposeArgs(i: z.output<typeof proposeInput>): Json {
  const clean = (t: string) => maskSecrets(t).text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, "");
  return i.items.map((x) => ({ ...x, title: clean(x.title), content: clean(x.content), ...(x.quote ? { quote: clean(x.quote) } : {}) }));
}

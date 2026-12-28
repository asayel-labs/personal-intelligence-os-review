// Self-questions (pure, no AI). "نبذة عني", "من أنا؟", "ما مهاراتي؟" ask about the owner as a whole,
// not about a word: they share almost no vocabulary with the notes that answer them, so lexical
// ranking finds nothing and vector ranking needs an index the owner may not have built yet. The
// intent is recognised here from generic phrasing (nothing about any particular person) and mapped
// to the memory kinds that hold the answer; retrieval then reads those kinds through knowledge_at,
// which applies the as-of point in SQL. Third parties (`person`) are never part of a self-answer.
import type { MemoryKind } from "../supabase/types.ts";
import { searchNorm } from "./glossary.ts";

export type SelfIntent = "profile" | "experience" | "projects" | "skills" | "timeline" | "strengths" | "fit" | "decisions" | "goals" | "growth";

type Rule = {
  intent: SelfIntent;
  /** Patterns on the normalised question (searchNorm: no "ال", ة→ه, أ/إ/آ→ا, ى→ي). */
  ask: RegExp[];
  /** Kinds that answer it, most relevant first. */
  kinds: MemoryKind[];
  /** Normalised word stems that make an item of those kinds more relevant (prefix match). */
  stems: string[];
};

// More specific intents first: "ما المشاريع التي عملت عليها؟" is about projects, not the whole profile.
// Saudi colloquial forms sit beside the standard ones ("وش سويت", "مين انا", "وين اشتغلت").
const RULES: Rule[] = [
  {
    intent: "timeline",
    ask: [/(^| )(عمري|سني|مواليدي|تخرجي|تخرجت|اتخرجت|متى تخرجت)( |$)/, /(^| )سنوات خبرتي( |$)/, /(^| )كم سنه (خبره|اشتغلت|عملت)( |$)/, /(^| )(how old am i|my age|when did i graduate|years of experience)( |$)/],
    kinds: ["fact", "memory", "project", "skill", "decision"],
    stems: ["تخرج", "جامع", "بكالوريوس", "ماجستير", "دكتوراه", "دراس", "شهاد", "سنه", "سنوات", "عام", "خبر", "عمل", "وظيف", "عمر", "ميلاد", "graduat", "degree", "universit", "bachelor", "master", "year", "born", "age", "experience"],
  },
  {
    intent: "projects",
    ask: [/(^| )مشاريعي( |$)/, /(^| )مشروعاتي( |$)/, /(^| )اعمالي( |$)/, /(^| )مشاريع .*(عملت|اشتغلت|نفذت|بنيت|شاركت|سويت)/, /(^| )(وش|ايش) (سويت|اشتغلت عليه|بنيت)( |$)/, /(^| )my projects?( |$)/, /projects? (.* )?i (.* )?(worked|built|done|led)/],
    kinds: ["project", "fact", "memory", "skill"],
    stems: ["مشروع", "مشاريع", "منتج", "نفذ", "بني", "طور", "project", "built", "product"],
  },
  {
    intent: "growth",
    ask: [/(^| )(اطور|نطور|تطوير\S*|بتطوير\S*|اتعلم|اتعلمه|تعلمه)( |$)/, /(^| )(what should i learn|skills? to (develop|improve|learn))( |$)/],
    kinds: ["skill", "goal", "interest", "lesson", "project", "plan"],
    stems: ["مهار", "تعلم", "تطوير", "هدف", "اهتم", "دوره", "skill", "learn", "goal", "course"],
  },
  {
    intent: "strengths",
    ask: [/(^| )(قوتي|مميزاتي|ميزاتي|ابرز ما يميزني|يميزني)( |$)/, /(^| )(وش|ايش|ما) (اميز|اقوى)( |$)/, /(^| )(my strengths?|what am i good at|what i m good at)( |$)/],
    kinds: ["skill", "project", "lesson", "fact", "memory"],
    stems: ["مهار", "اتقن", "انجز", "نجح", "قوه", "تميز", "خبر", "قاد", "skill", "strength", "achiev", "led", "won"],
  },
  {
    intent: "fit",
    ask: [/(^| )(شخصيتي|يناسبني|يناسب شخصيتي|تناسبني)( |$)/, /(^| )(مجال|تخصص|وظيفه) .*(اقرب|انسب)( |$)/, /(^| )(my personality|suits me|fits me|right field for me)( |$)/],
    kinds: ["interest", "preference", "skill", "goal", "belief", "project", "lesson"],
    stems: ["اهتم", "احب", "افضل", "شغف", "هدف", "مهار", "مجال", "استمتع", "interest", "prefer", "passion", "goal", "field", "enjoy"],
  },
  {
    intent: "decisions",
    ask: [/(^| )(قراراتي|قرارتي|خياراتي|اختياراتي)( |$)/, /(^| )(my decisions|my choices|how i decide)( |$)/],
    kinds: ["decision", "lesson", "belief", "preference", "goal", "plan"],
    stems: ["قرر", "قرار", "اختار", "خيار", "تعلم", "درس", "decid", "chose", "choice", "lesson"],
  },
  {
    intent: "goals",
    ask: [/(^| )(اهدافي|هدفي|طموحاتي|طموحي|خططي)( |$)/, /(^| )(my goals?|my plans|my ambitions?)( |$)/],
    kinds: ["goal", "plan", "decision", "interest"],
    stems: ["هدف", "خطه", "طموح", "اريد", "ابغى", "goal", "plan", "want", "aim"],
  },
  {
    intent: "skills",
    ask: [/(^| )مهاراتي( |$)/, /(^| )مهارتي( |$)/, /(^| )قدراتي( |$)/, /(^| )ماذا اتقن( |$)/, /(^| )(وش|ايش) اعرف اسوي( |$)/, /(^| )my skills?( |$)/, /what (am i|i m) good at/],
    kinds: ["skill", "fact", "project", "lesson"],
    stems: ["مهار", "اتقان", "ادوات", "اداه", "تقني", "skill", "tool", "proficien"],
  },
  {
    intent: "experience",
    ask: [/(^| )خبراتي( |$)/, /(^| )خبرتي( |$)/, /(^| )مسيرتي( |$)/, /(^| )مساري( |$)/, /(^| )وظائفي( |$)/, /(^| )وظيفتي( |$)/, /(^| )شغلي( |$)/, /(^| )(اين|وين) (عملت|اشتغلت)( |$)/, /(^| )my (work )?experiences?( |$)/, /(^| )my career( |$)/, /where (have i|did i) work/],
    kinds: ["fact", "memory", "project", "skill", "lesson"],
    stems: ["خبر", "عمل", "وظيف", "مسير", "منصب", "شرك", "دور", "experience", "work", "job", "role", "career", "company", "position"],
  },
  {
    intent: "profile",
    ask: [/(^| )نبذه عني( |$)/, /(^| )نبذه عن نفسي( |$)/, /(^| )(من|مين) انا( |$)/, /(^| )عرفني( |$)/, /(^| )عرف (بي|عني)( |$)/, /(^| )تعريف (بي|عني)( |$)/, /(^| )سيرتي( |$)/, /(^| )سيره ذاتيه( |$)/, /(^| )ملخص عني( |$)/, /(^| )(وش|ايش|ماذا) تعرف عني( |$)/, /(^| )(قل|قول|احك|احكي|تكلم) (لي )?عني( |$)/, /(^| )about me( |$)/, /(^| )who am i( |$)/, /(^| )my (bio|profile|background)( |$)/, /(^| )tell me about (myself|me)( |$)/],
    kinds: ["skill", "project", "fact", "goal", "interest", "memory", "lesson", "preference"],
    stems: ["خبر", "عمل", "مهار", "مشروع", "تخصص", "دراس", "شهاد", "هدف", "اهتمام", "experience", "work", "skill", "project", "degree", "role", "goal"],
  },
];

const PROFILE = RULES.find((r) => r.intent === "profile")!;

/** The question speaks about the asker ("me", "my", "عني", "فيني", "حياتي"). Used only with a reasoning mode. */
const SELF = /(^| )(انا|عني|فيني|لي|نفسي|حياتي|me|myself|my|i)( |$)/;

export type IntentPlan = { intent: SelfIntent; kinds: MemoryKind[]; stems: string[] };

/**
 * Every rule the question matches contributes its kinds and stems ("the relation between my past
 * experience and my current projects" draws on both); the first match names the intent. With
 * `selfFallback` (a question that asks for an estimate, analysis or advice), a question about the
 * asker that matches no rule still reads the profile kinds, so it is not answered by its words alone.
 */
export function selfIntent(question: string, opts: { selfFallback?: boolean } = {}): IntentPlan | null {
  const q = searchNorm(question);
  if (!q) return null;
  // The conjunction "و" sticks to the next word ("ومشاريعي"); both spellings are tried, so a word
  // that begins with و itself ("وظيفتي") still matches as written.
  const bare = q.replace(/(^| )و(?=[ء-ي]{3,})/g, "$1");
  const hits = RULES.filter((r) => r.ask.some((re) => re.test(q) || re.test(bare)));
  if (!hits.length && opts.selfFallback && SELF.test(q)) hits.push(PROFILE);
  if (!hits.length) return null;
  return {
    intent: hits[0].intent,
    kinds: [...new Set(hits.flatMap((r) => r.kinds))],
    stems: [...new Set(hits.flatMap((r) => r.stems))],
  };
}

export type IntentCandidate = { memoryId: string; kind: MemoryKind; title: string; content: string; validFrom: string };

/**
 * Orders the candidates for an intent: stem hits (title counts double), then kind priority, then the
 * most recent valid time; kinds outside the plan are dropped. At most `perKind` from one kind come
 * before any second item of another, so a profile is not eight facts and nothing else.
 */
export function rankForIntent<T extends IntentCandidate>(plan: IntentPlan, rows: T[], limit: number, perKind = 3): T[] {
  const prio = new Map(plan.kinds.map((k, i) => [k, i]));
  const hits = (text: string) => {
    const words = searchNorm(text).split(" ");
    return plan.stems.reduce((n, s) => n + (words.some((w) => w.startsWith(s)) ? 1 : 0), 0);
  };
  const scored = rows
    .filter((r) => prio.has(r.kind))
    .map((r) => ({ r, s: hits(r.title) * 2 + hits(r.content.slice(0, 2000)) }))
    .sort((a, b) => b.s - a.s || (prio.get(a.r.kind)! - prio.get(b.r.kind)!) || b.r.validFrom.localeCompare(a.r.validFrom));
  const first: T[] = [];
  const rest: T[] = [];
  const taken = new Map<MemoryKind, number>();
  for (const { r } of scored) {
    const n = taken.get(r.kind) ?? 0;
    (n < perKind ? first : rest).push(r);
    taken.set(r.kind, n + 1);
  }
  return [...first, ...rest].slice(0, limit);
}

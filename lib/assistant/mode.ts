// What kind of answer the question asks for (pure, zero tokens). "How old do you think I
// am?" asks for an estimate, "what should I learn next?" for advice, "what patterns repeat in my
// decisions?" for analysis; "when did I graduate?" for a recorded fact. The mode tells the model
// which reasoning the user explicitly invited, so it does not abstain merely because no note states
// the answer word for word — and it never turns an estimate or an opinion into a fact. Generic
// phrasing only (Modern Standard Arabic, Saudi colloquial, English); nothing about any person.
import { searchNorm } from "../retrieval/glossary.ts";

export type QuestionMode = "estimate" | "advice" | "analysis" | "lookup";

// Patterns run on searchNorm output: "ال" removed (الأفضل → افضل), ة→ه, أ/إ/آ→ا, ى→ي, no punctuation.
const RULES: { mode: Exclude<QuestionMode, "lookup">; ask: RegExp[] }[] = [
  {
    mode: "estimate",
    ask: [
      /(^| )(تتوقع|توقع|اتوقع|متوقع|توقعك|تقديرك|تقدير|تخمين|خمن|تخمن|تقريبا|بالتقريب|احتمال|ترجح|رجح)( |$)/,
      /(^| )كم (عمري|سني|سنه|سنوات|راتبي)( |$)/,
      /(^| )(how old|estimate|guess|roughly|approximately|likely|probably)( |$)/,
    ],
  },
  {
    mode: "advice",
    ask: [
      /(^| )(تنصحني|انصحني|نصيحتك|نصيحه|تقترح|اقترح|تقترحه|توصيتك|توصي)( |$)/,
      /(^| )(وش|ايش|ما|شو) (افضل|احسن|انسب)( |$)/,
      /(^| )(افضل|احسن|انسب) لي( |$)/,
      /(^| )(يناسبني|اركز|اطور|اتعلم|اسوي)( |$)/,
      /(^| )(should i|recommend|suggest|advise|advice|what next)( |$)/,
    ],
  },
  {
    mode: "analysis",
    ask: [
      /(^| )(انماط|نمط|متكرره|يتكرر|علاقه|رابط|يربط|اربط|قوتي|ضعفي|قوه|اقرب|شخصيتي|تحليل|حلل|تشوف|رايك|برايك|ليش|لماذا|تفسر|تفسير|مقارنه|قارن|ينسجم|تنسجم|يتعارض|تتعارض|يتوافق|تتوافق|يتماشي|تتماشي)( |$)/,
      /(^| )(يعنيه|يعني|معني) (ذلك|هذا|كل هذا)( |$)/, // "what does that mean for my decisions?"
      /(^| )(patterns?|relationship|connect|strengths?|weakness(es)?|fits?|personality|analy[sz]e|why|compare|opinion|think)( |$)/,
    ],
  },
];

export function questionMode(question: string): QuestionMode {
  const q = searchNorm(question);
  const bare = q.replace(/(^| )و(?=[ء-ي]{3,})/g, "$1"); // "وتنصحني" → "تنصحني"
  for (const r of RULES) if (r.ask.some((re) => re.test(q) || re.test(bare))) return r.mode;
  return "lookup";
}

/** The line added to the answer prompt for this mode (English: the model reads it, the user does not). */
export const MODE_HINT: Record<QuestionMode, string> = {
  estimate:
    "She asks for an ESTIMATE. Give your best approximate answer as an 'estimate' claim (a range is better than a point), cite the items whose facts it rests on, and put in 'assumptions' the short assumptions that bridge those facts to the estimate, including general-knowledge ones (e.g. a typical age at a given degree). Do not refuse because no item states the value.",
  advice:
    "She asks for ADVICE or your opinion. Give it plainly as 'recommendation' claims grounded in the cited items (her goals, skills, experience, decisions), with the reason in the same sentence. Put any assumption it needs in 'assumptions'.",
  analysis:
    "She asks for ANALYSIS (patterns, strengths, fit, relations, reasons). Connect several items into 'inference' claims, each citing the items it combines. Do not refuse because no single item states the conclusion. If something is missing, say it once, only in the 'missing' claim, never also inside another claim.",
  lookup: "She asks about what she has recorded. Answer exactly what is asked, usually in one claim. Add a second only when it changes how the first should be read, such as a later change, with its date and reason. When the header above gives a past date, the first claim says it speaks of that date (\"on 15 July …\"); leave out people, projects or numbers she did not ask about. Reason ('inference') only where the items clearly imply it.",
};

/**
 * Model, effort and output budget per mode, all in code. A recorded-knowledge question is
 * answered by the fast tier; analysis, estimates and advice by the reasoning tier. Both at low
 * reasoning effort: the measured medium-effort answers spent most of their tokens and time thinking
 * (run: 1.6k–4.1k output tokens, 41–66 s) for answers this size.
 */
export type AnswerPlan = { tier: "fast" | "reasoning"; effort: "low"; maxTokens: number };
export const ANSWER_PLAN: Record<QuestionMode, AnswerPlan> = {
  lookup: { tier: "fast", effort: "low", maxTokens: 2000 },
  analysis: { tier: "reasoning", effort: "low", maxTokens: 2500 },
  estimate: { tier: "reasoning", effort: "low", maxTokens: 2500 },
  advice: { tier: "reasoning", effort: "low", maxTokens: 2500 },
};

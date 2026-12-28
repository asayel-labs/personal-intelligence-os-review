// Life domains: where a memory belongs in the owner's story — computed by rule from the
// memory kind and, for general kinds, a small bilingual vocabulary. The owner can change any domain
// (memory_facets); that choice always wins. People are never part of the owner's own evolution:
// a fact about someone else must not read as the owner's career.
import type { LifeDomain, MemoryKind } from "../supabase/types.ts";
import { mentions, normalize } from "./text.ts";

export const DOMAINS: readonly LifeDomain[] = [
  "career", "education", "skills", "projects", "goals", "priorities", "interests", "preferences", "values", "working_style", "people", "other",
];

/** Domains that make up the owner's story (people and unclassified items are context only). */
export const STORY_DOMAINS: ReadonlySet<LifeDomain> = new Set(DOMAINS.filter((d) => d !== "people" && d !== "other"));

const FIXED: Partial<Record<MemoryKind, LifeDomain>> = {
  skill: "skills",
  project: "projects",
  goal: "goals",
  plan: "goals",
  interest: "interests",
  idea: "interests",
  preference: "preferences",
  person: "people",
};

// Normalised stems (lib/evolution/text#normalize). Order matters: the first domain that matches wins.
const VOCAB: [LifeDomain, string[]][] = [
  ["career", ["وظيف", "وظيفه", "دوام", "مسمي", "منصب", "شركه", "صاحب عمل", "متدرب", "تدريب تعاوني", "ترقيه", "استقلت", "عمل حر", "مستقل", "موظف", "عينت", "التحقت ب",
    "role", "job", "position", "employer", "company", "intern", "freelanc", "promot", "hired", "career", "joined"]],
  ["education", ["ماجستير", "بكالوريوس", "دكتوراه", "جامعه", "دراس", "ادرس", "مقرر", "تخرج", "شهاده", "دوره", "ابتعاث",
    "degree", "master", "bachelor", "phd", "university", "course", "graduat", "certific", "studying", "thesis"]],
  ["priorities", ["اولوي", "اركز", "تركيزي", "الاهم", "priorit", "focus"]],
  ["values", ["اؤمن", "قيمه", "قيمي", "مبدا", "مبادئ", "believe", "value", "principle"]],
  ["working_style", ["اسلوب", "طريقه عملي", "طريقتي", "اعمل بشكل", "عادتي", "روتين", "اتخاذ القرار", "اقرر", "workflow", "habit", "routine", "work style", "how i work", "decide"]],
  ["preferences", ["افضل العمل", "افضل ان", "احب", "لا احب", "اكره", "prefer", "i like", "i dislike"]],
];

export function ruleDomain(kind: MemoryKind, title: string | null, content: string | null, linkedKinds: ReadonlySet<MemoryKind> = new Set()): LifeDomain {
  const fixed = FIXED[kind];
  if (fixed) return fixed;
  const text = normalize(`${title ?? ""} ${content ?? ""}`);
  for (const [domain, words] of VOCAB) if (mentions(text, words)) return domain;
  if (kind === "decision") return linkedKinds.has("project") ? "projects" : "working_style";
  if (kind === "lesson") return "working_style";
  if (kind === "belief") return "values";
  return "other";
}

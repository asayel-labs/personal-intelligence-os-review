// Change labels: what kind of change a version records — code first.
// `change_type` says how the change was written (create/update/correct/retract/carry/merge);
// the label says what it means for the person: a real change in the world, a project changing
// state, more detail, the same thing reworded, a correction of the record, a retraction.
// Only `world_change` and `status_change` (and beginnings/endings) count as personal evolution.
// Rules run in a fixed order; pairs the rules cannot decide are marked `ambiguous` (the only ones
// an AI may later suggest a label for). The owner's own label always wins.
import type { ChangeLabel, ChangeType } from "../supabase/types.ts";
import { coverage, jaccard, normalize, numbers, sameSet, tokens } from "./text.ts";

export type LabelVersion = {
  changeType: ChangeType;
  title: string | null;
  content: string | null;
  validFrom: string;
  /** The reason written with the change (mandatory for updates): the owner's own words. */
  reason?: string | null;
};

export type LabelResult = {
  label: ChangeLabel;
  /** Which rule decided (stable code, shown in the record and used by the evaluation). */
  rule: string;
  /** The rules could not decide with confidence: an AI suggestion may be asked for this pair. */
  ambiguous: boolean;
};

// Project/goal state vocabulary (normalised forms). The last state mentioned in a text is its state.
const STATES: [state: string, words: string[]][] = [
  ["active", ["نشط", "جار", "قيد التنفيذ", "قيد العمل", "اعمل علي", "مستمر", "بدات", "active", "ongoing", "in progress", "started", "working on"]],
  ["paused", ["متوقف", "موقوف", "معلق", "مؤجل", "اجلت", "توقفت", "paused", "on hold", "postponed", "stalled", "مؤرشف", "archived"]],
  ["done", ["مكتمل", "اكتمل", "انتهي", "انهيت", "سلمت", "تم تسليم", "اطلق", "نشرت", "completed", "done", "finished", "shipped", "launched", "delivered"]],
  ["cancelled", ["الغيت", "الغي هذا", "ملغي", "تخليت", "تركت", "cancelled", "canceled", "abandoned", "dropped"]],
];

export function stateOf(text: string | null | undefined): string | null {
  const t = ` ${normalize(text)} `;
  let best: { state: string; at: number } | null = null;
  for (const [state, words] of STATES) {
    for (const w of words) {
      const at = t.lastIndexOf(` ${w}`);
      if (at >= 0 && (!best || at > best.at)) best = { state, at };
    }
  }
  return best?.state ?? null;
}

const textOf = (v: Pick<LabelVersion, "title" | "content">) => `${v.title ?? ""}\n${v.content ?? ""}`;

// Positive signals of a real change (normalised forms). Without one of these, a difference in wording
// is never called a real change with certainty: a paraphrase and a subtle change look alike to rules.
const LEVELS: [level: number, words: string[]][] = [
  [1, ["مبتدي", "مبتدئ", "مبتديه", "مبتدئه", "beginner", "novice"]],
  [2, ["متوسط", "متوسطه", "intermediate"]],
  [3, ["متقدم", "متقدمه", "advanced"]],
  [4, ["خبير", "خبيره", "محترف", "محترفه", "expert"]],
];
const MARKERS = [
  "صرت", "اصبحت", "انتقلت", "تحولت", "غيرت", "بدل", "بدلا", "لم اعد", "لم يعد", "لم تعد", "تركت", "تخرجت", "ترقيت", "قبلت",
  "حصلت علي", "انضممت", "استقلت", "توقفت عن", "اجلت", "no longer", "instead", "switched", "moved", "became", "now i", "quit", "promoted",
  "graduated", "joined", "left", "عدت", "رجعت", "returned",
];
// The author's reason says the change is only wording or a typo: their own words decide.
const REWORD_REASONS = ["صياغه", "اعاده صياغه", "اعدت صياغه", "خطا املائي", "املاء", "تنسيق", "reword", "rephrase", "typo", "wording"];
const NEGATIONS = ["لا", "لم", "لن", "ليس", "ليست", "لست", "غير", "ما عدت", "not", "no", "never", "dont", "don't", "doesnt"];

export function levelOf(text: string): number | null {
  const t = ` ${normalize(text)} `;
  let best: { level: number; at: number } | null = null;
  for (const [level, words] of LEVELS) for (const w of words) {
    const at = t.lastIndexOf(` ${w}`);
    if (at >= 0 && (!best || at > best.at)) best = { level, at };
  }
  return best?.level ?? null;
}
const has = (text: string, w: string) => ` ${normalize(text)} `.includes(` ${w} `) || ` ${normalize(text)} `.includes(` ${w}`);
const negations = (text: string) => ` ${normalize(text)} `.split(" ").filter((w) => NEGATIONS.includes(w)).length;
const latin = (text: string) => new Set((normalize(text).match(/[a-z][a-z0-9+#.]{1,}/g) ?? []).filter((w) => w.length > 1));

/**
 * Label of a transition from `prev` to `next` content (both versions of one memory).
 * `rewritesPast`: the new version's valid time does not start later than the old one's
 * (the record of the same period was rewritten — a correction, whatever it was called).
 */
export function classifyTransition(prev: Pick<LabelVersion, "title" | "content" | "validFrom">, next: LabelVersion): LabelResult {
  if (next.changeType === "retract") return { label: "retraction", rule: "retract", ambiguous: false };
  if (next.changeType === "correct") return { label: "correction", rule: "explicit_correct", ambiguous: false };

  const a = textOf(prev);
  const b = textOf(next);
  const later = Date.parse(next.validFrom) > Date.parse(prev.validFrom);
  if (normalize(a) === normalize(b)) {
    return later
      ? { label: "restatement", rule: "same_text_later_period", ambiguous: false }
      : { label: "correction", rule: "same_text_redated", ambiguous: false };
  }
  if (!later) return { label: "correction", rule: "rewrites_past", ambiguous: false };

  const sa = stateOf(a);
  const sb = stateOf(b);
  if (sb && sa !== sb) return { label: "status_change", rule: "state_vocabulary", ambiguous: false };

  const ta = tokens(a);
  const tb = tokens(b);
  const sim = jaccard(ta, tb);
  const numbersSame = sameSet(numbers(a), numbers(b));
  if (next.reason && REWORD_REASONS.some((w) => has(next.reason!, w)) && numbersSame) {
    return { label: "rewording", rule: "reason_says_rewording", ambiguous: false };
  }
  // A flipped negation ("I like…" → "I don't like…") is a change however similar the words are.
  if (negations(a) !== negations(b)) return { label: "world_change", rule: "negation_flip", ambiguous: false };
  if (numbersSame && sim >= 0.8) return { label: "rewording", rule: "minor_wording", ambiguous: false };
  const added = new Set(tb.filter((w) => !ta.includes(w))).size;
  const la = levelOf(a);
  const lb = levelOf(b);
  if (la !== null && lb !== null && la !== lb) return { label: "world_change", rule: "level_changed", ambiguous: false };
  if (!numbersSame) return { label: "world_change", rule: "numbers_changed", ambiguous: false };
  if (coverage(ta, tb) >= 0.9 && added >= 3) return { label: "elaboration", rule: "superset", ambiguous: false };
  const ea = latin(a);
  const eb = latin(b);
  if (ea.size > 0 && eb.size > 0 && ![...eb].some((w) => ea.has(w))) return { label: "world_change", rule: "named_thing_changed", ambiguous: false };
  const marker = MARKERS.find((m) => (has(b, m) && !has(a, m)) || (next.reason ? has(next.reason, m) : false));
  if (marker) return { label: "world_change", rule: "change_marker", ambiguous: false };
  // Different words, no signal: a paraphrase or a subtle change. Shown as a possible change, never a certain one.
  return { label: "world_change", rule: sim >= 0.55 ? "partial_overlap" : "unexplained_difference", ambiguous: true };
}

/**
 * Label of one version in the raw history (the record view and the owner's relabel control).
 * `superseded`: the version it replaced (supersedes_version_id), when there is one.
 */
export function labelVersion(v: LabelVersion, superseded: LabelVersion | null): LabelResult | null {
  switch (v.changeType) {
    case "carry":
      return null; // system re-assertion of unchanged content: never a change
    case "create":
      return { label: "new_knowledge", rule: "create", ambiguous: false };
    case "merge":
      return { label: "restatement", rule: "merge", ambiguous: false };
    case "retract":
      return { label: "retraction", rule: "retract", ambiguous: false };
    case "correct":
      return { label: "correction", rule: "explicit_correct", ambiguous: false };
    case "update":
      return superseded
        ? classifyTransition(superseded, v)
        : { label: "world_change", rule: "update_without_predecessor", ambiguous: true };
  }
}

/** The owner's label wins over an AI suggestion, which wins over the rules. */
export function effectiveLabel(rule: LabelResult | null, override: { label: ChangeLabel; method: "ai" | "user" } | undefined): (LabelResult & { method: "rule" | "ai" | "user" }) | null {
  if (override) return { label: override.label, rule: override.method === "user" ? "owner" : "ai_suggested", ambiguous: false, method: override.method };
  return rule ? { ...rule, method: "rule" } : null;
}

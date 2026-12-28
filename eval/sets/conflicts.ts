import { versionLocator, type FixtureModel } from "../fixture.ts";
import type { EvalCase } from "./types.ts";
import heldout from "./conflicts-heldout.json" with { type: "json" };
import kinds from "./conflict-kinds.json" with { type: "json" };

/**
 * C — conflict detection with the production judge + deterministic quote gate.
 * Each case is one (written, candidate) pair; "written" is the later-recorded version, as in
 * detection on write. A contradiction counts as detected only when a `contradicts` flag survives
 * the gate; a false positive is a `contradicts` flag on a compatible pair (other flags —
 * duplicates/refines — are reported separately).
 *
 *  - 8 contradictions: the fixture's `contradicts` conflicts that were resolved as real
 *    (c-paper is excluded: the user dismissed it as not a conflict).
 *  - 20 compatible-but-similar pairs written here from fixture versions (same people, projects
 *    or numbers; no contradiction), incl. c-paper and three pairs that agree (possible duplicates).
 *  - 1 informational duplicate (c-dup), not counted in TP/FP.
 */
export const CONTRADICTIONS = ["c-scope", "c-deadline", "c-rate", "c-readme", "c-coauthor", "c-start", "c-phase2", "c-income"];
export const DUPLICATES = ["c-dup"];

export const COMPATIBLE_PAIRS: [string, string, string][] = [
  ["paper.v1", "no-december.v1", "c-paper: dismissed by the user (the paper is thesis work, not freelance)"],
  ["hessa-reminder.v1", "deadline.v2", "both say 8 December (agreement)"],
  ["invoice.v1", "rate.v2", "both say 180 from 1 August (agreement)"],
  ["scope.v2", "grad.v2", "both describe semantic search (agreement)"],
  ["stack.v2", "pgvector.v1", "the stack uses pgvector; Noura is learning it"],
  ["grad.v1", "hessa.v2", "project supervised by Dr. Hessa; her office hours"],
  ["grad.v1", "reem.v1", "Reem is a teammate on the project"],
  ["career.v2", "offer.v1", "freelance direction vs an undecided offer"],
  ["dot.v1", "mona.v1", "Mona manages the studio project"],
  ["dot.v1", "rate.v1", "the studio project and its hourly rate"],
  ["bakery.v1", "income.v1", "a client project and an income goal"],
  ["nextjs.v1", "portfolio.v2", "Next.js skill and the Next.js portfolio plan"],
  ["nlp.v2", "tokenizers.v1", "NLP level and the tokenizer evaluation"],
  ["khalid.v1", "pgvector.v2", "Khalid knows pgvector; Noura's level grew"],
  ["me.v1", "riyadh.v2", "Noura lives in Riyadh; moved in January"],
  ["sara.v1", "offer-terms.v1", "Sara made the offer; its start date"],
  ["career.v1", "phd.v1", "join a company after graduation; postpone PhD"],
  ["no-december.v1", "bakery.v2", "declined phase two because of the submission"],
  ["dot.v1", "invoice.v1", "the studio project and its invoice"],
  ["hessa-feedback.v1", "scope.v2", "chatbots out of scope; scope became semantic search"],
];

/** Orders a pair so the later-recorded version is the "written" one (detection-on-write shape). */
function ordered(model: FixtureModel, a: string, b: string): [string, string] {
  const va = model.versions.get(a), vb = model.versions.get(b);
  if (!va || !vb) throw new Error(`unknown version ${!va ? a : b}`);
  return va.at > vb.at || (va.at === vb.at && va.seq > vb.seq) ? [a, b] : [b, a];
}

export function conflictCases(model: FixtureModel): EvalCase[] {
  const fromFixture = (key: string, label: "contradicts" | "duplicates"): EvalCase => {
    const c = model.conflicts.find((x) => x.key === key);
    if (!c) throw new Error(`unknown fixture conflict ${key}`);
    const [w, k] = ordered(model, c.a, c.b);
    return {
      set: "C", id: `C-${key.slice(2)}`, label: `[${label}] ${w} vs ${k} (${key})`,
      request: { op: "conflict", written: versionLocator(model, w), candidate: versionLocator(model, k) },
      expect: { kind: "conflict", label, fixtureConflict: key },
    };
  };
  return [
    ...CONTRADICTIONS.map((k) => fromFixture(k, "contradicts")),
    ...COMPATIBLE_PAIRS.map(([a, b, why], i) => {
      const [w, k] = ordered(model, a, b);
      return {
        set: "C" as const, id: `C-ok${String(i + 1).padStart(2, "0")}`, label: `[compatible] ${w} vs ${k} — ${why}`,
        request: { op: "conflict" as const, written: versionLocator(model, w), candidate: versionLocator(model, k) },
        expect: { kind: "conflict" as const, label: "compatible" as const },
      };
    }),
    ...DUPLICATES.map((k) => fromFixture(k, "duplicates")),
  ];
}

type InlinePair = { id: string; why: string; written: InlineMemory; candidate: InlineMemory };
type InlineMemory = { title: string; content: string; validFrom?: string; validTo?: string };

/**
 * CH — held-out conflict pairs (conflicts-heldout.json): inline synthetic texts judged by the same
 * production judge + gate, written before the judge was changed and never used to tune it.
 * Same size and target as C (8 contradictions, 20 compatible pairs).
 */
export function heldoutConflictCases(): EvalCase[] {
  const mk = (p: InlinePair, label: "contradicts" | "compatible"): EvalCase => ({
    set: "CH", id: `CH-${p.id}`, label: `[${label}] ${p.written.title} vs ${p.candidate.title} — ${p.why}`,
    request: { op: "conflict_text", written: p.written, candidate: p.candidate },
    expect: { kind: "conflict", label },
  });
  return [
    ...(heldout.contradictions as InlinePair[]).map((p) => mk(p, "contradicts")),
    ...(heldout.compatible as InlinePair[]).map((p) => mk(p, "compatible")),
  ];
}

type KindPair = InlinePair & { kind: "logical" | "temporal" | "decision" | "goal_tension" };

/**
 * CK — conflict kinds (conflict-kinds.json): 4 inline pairs per kind (logical, temporal,
 * decision, goal_tension) + 8 compatible near-misses, written before the judge learned kinds and
 * never used to tune it. C and CH keep their own labels and scoring; CK measures the kind as well.
 */
export function conflictKindCases(): EvalCase[] {
  return [
    ...(kinds.conflicts as KindPair[]).map((p): EvalCase => ({
      set: "CK", id: `CK-${p.id}`, label: `[contradicts:${p.kind}] ${p.written.title} vs ${p.candidate.title} — ${p.why}`,
      request: { op: "conflict_text", written: p.written, candidate: p.candidate },
      expect: { kind: "conflict_kind", label: "contradicts", conflictKind: p.kind },
    })),
    ...(kinds.compatible as InlinePair[]).map((p): EvalCase => ({
      set: "CK", id: `CK-${p.id}`, label: `[compatible] ${p.written.title} vs ${p.candidate.title} — ${p.why}`,
      request: { op: "conflict_text", written: p.written, candidate: p.candidate },
      expect: { kind: "conflict_kind", label: "compatible" },
    })),
  ];
}

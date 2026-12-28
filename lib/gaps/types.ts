// Knowledge Blind Spots («ما لم أعرفه بعد») — shared shapes. Pure.
import type { EpistemicStatus, LifeDomain, MemoryKind } from "../supabase/types.ts";
import type { EvoInput } from "../evolution/model.ts";

export const GAP_TYPES = [
  "deadline_passed", "ended", "open_decision", "asked", "upstream_changed", "uncertain", "no_basis", "stale",
  "missing_link", "unserved_goal", "no_goal",
] as const;
export type GapType = (typeof GAP_TYPES)[number];

/** What the owner decided about a question. Unanswered questions are recomputed, never stored. */
export const GAP_STATUSES = ["answered", "snoozed", "dismissed", "not_important", "premise_rejected"] as const;
export type GapStatus = (typeof GAP_STATUSES)[number];

/** Something the assistant or the council needed and did not find. */
export type Demand = { id: string; source: "assistant" | "council"; at: string; text: string; cites: string[] };

export type GapDecision = {
  id: string; fingerprint: string; type: GapType; memoryId: string | null; versionId: string | null; status: GapStatus;
  question: string | null; snoozeUntil: string | null; snoozeCount: number; decidedAt: string;
};

export type GapInput = EvoInput & { demands: Demand[]; decisions: GapDecision[] };

/** One current item, as the detectors see it. */
export type Item = {
  memoryId: string; versionId: string; versionNo: number; kind: MemoryKind; domain: LifeDomain; epistemic: EpistemicStatus;
  title: string; content: string; validFrom: string; validTo: string | null;
  /** When the owner last wrote or confirmed it (record time; carries excluded). */
  touchedAt: string;
  state: string | null;
};

export type Ref = { memoryId: string; title: string };

export type Gap = {
  /** Ids only, so it survives redaction of the text: type, item, slot. */
  fingerprint: string;
  type: GapType;
  item: Item | null;
  /** The other end: what changed, or what the item may be linked to. */
  other: Item | null;
  /** The passed date (YYYY-MM or YYYY-MM-DD) for `deadline_passed`. */
  date: string | null;
  demand: (Demand & { times: number }) | null;
  /** Live goals and projects the answer touches, nearest first. */
  affects: Ref[];
  /** What the question rests on, openable. */
  basis: Item[];
};

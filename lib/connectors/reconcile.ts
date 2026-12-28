// What an imported statement means for the knowledge that exists. Pure and decided by code:
// new information, a correction of a record, a real change over time, or nothing at all.
import { classifyTransition } from "../evolution/labels.ts";
import { jaccard, normalize, tokens } from "../evolution/text.ts";
import type { Statement } from "./types.ts";

export type Current = { memoryId: string; kind: string; title: string; content: string; versionNo: number; validFrom: string; validTo: string | null };

/** What happened to the last proposal about this external thing. */
export type Followed = {
  fingerprint: string;
  /** Still waiting for the owner. */
  pendingProposalId: string | null;
  /** The owner said no: the thing stays quiet, whatever happens to it later. */
  rejected: boolean;
  /** Approved once, and the memory was deleted since. */
  removed: boolean;
  memory: Current | null;
};

export type Decision =
  /** `replaces`: a waiting change the source has since taken back; approving it would record something untrue. */
  | { do: "nothing"; why: "same" | "rejected" | "removed"; replaces?: string }
  /** Already known in the owner's own words: followed from now on, nothing to approve. */
  | { do: "recognise"; memory: Current }
  | { do: "propose"; replaces: string | null }
  | { do: "change"; memory: Current; type: "update" | "correct"; certain: boolean; replaces: string | null; validFrom: string };

const text = (x: { title: string; content: string }) => `${x.title}\n${x.content}`;
export const sameWords = (a: { title: string; content: string }, b: { title: string; content: string }) => normalize(text(a)) === normalize(text(b));

export function decide(s: Statement, fp: string, followed: Followed | null, existing: readonly Current[], now: string): Decision {
  if (followed) {
    if (followed.rejected) return { do: "nothing", why: "rejected" };
    if (followed.removed) return { do: "nothing", why: "removed" };
    if (followed.fingerprint === fp && (followed.memory || followed.pendingProposalId)) return { do: "nothing", why: "same" };
    if (followed.memory) return change(s, followed.memory, followed.pendingProposalId, now);
    return { do: "propose", replaces: followed.pendingProposalId };
  }
  const mine = tokens(text(s));
  const twin = existing.find((m) => sameWords(m, s) || (m.kind === s.kind && jaccard(mine, tokens(text(m))) >= 0.85 && classifyTransition({ ...m }, { ...s, changeType: "update", validFrom: now }).label === "rewording"));
  return twin ? { do: "recognise", memory: twin } : { do: "propose", replaces: null };
}

function change(s: Statement, m: Current, replaces: string | null, now: string): Decision {
  if (sameWords(m, s)) return { do: "nothing", why: "same", ...(replaces ? { replaces } : {}) };
  // The new state starts when the provider says it did, if that is after what is recorded; otherwise now.
  const since = Date.parse(s.since) > Date.parse(m.validFrom) ? s.since : now;
  const label = classifyTransition(m, { title: s.title, content: s.content, changeType: "update", validFrom: since });
  // The same facts in other words: the record is put right for the same period, nobody's life changed.
  if (label.label === "rewording") return { do: "change", memory: m, type: "correct", certain: true, replaces, validFrom: m.validFrom };
  return { do: "change", memory: m, type: "update", certain: !label.ambiguous, replaces, validFrom: since };
}

import { expectedKnowledge, expectedLinks, ms, type Fixture, type FixtureModel } from "../fixture.ts";
import type { EvalCase } from "./types.ts";

/**
 * T — 15 scripted bitemporal points. Expected sets of versions AND links are computed
 * from the fixture by the independent oracle in ../fixture.ts before the run; the database's
 * knowledge_at/links_at must match them exactly. Points sit at 12:00 or mid-hour, away from the
 * fixture's event instants and from 00:00 valid-time boundaries.
 *
 * "recorded" = what the brain held at system time t about valid time t (knowledge_at(t, t)).
 * "valid"    = what is true at valid time t according to what is known now (knowledge_at(now, t));
 *              it assumes the demo account is in its seed state (run with --reset).
 */
export const TEMPORAL_POINTS: { id: string; mode: "recorded" | "valid"; t: string; label: string }[] = [
  { id: "T01", mode: "recorded", t: "2026-06-09T12:00:00Z", label: "first project plan; Firebase not yet a decision" },
  { id: "T02", mode: "recorded", t: "2026-07-05T12:00:00Z", label: "deadline copied as 15 Dec; office hours still Sunday" },
  { id: "T03", mode: "recorded", t: "2026-08-05T12:00:00Z", label: "scope changed to semantic search the same day" },
  { id: "T04", mode: "recorded", t: "2026-08-18T14:00:00Z", label: "reminder recorded, deadline not yet corrected" },
  { id: "T05", mode: "recorded", t: "2026-09-10T16:30:00Z", label: "invoice recorded, rate not yet updated" },
  { id: "T06", mode: "recorded", t: "2026-09-14T10:30:00Z", label: "Inbox batch pending: no pgvector/Khalid yet" },
  { id: "T07", mode: "recorded", t: "2026-09-15T12:00:00Z", label: "Khalid wrongly linked to the team (retracted next day)" },
  { id: "T08", mode: "recorded", t: "2026-10-11T21:00:00Z", label: "co-authorship still believed next to Reem's denial" },
  { id: "T09", mode: "recorded", t: "2026-10-12T12:00:00Z", label: "co-authorship retracted" },
  { id: "T10", mode: "recorded", t: "2026-11-19T12:00:00Z", label: "job offer still an open question" },
  { id: "T11", mode: "valid", t: "2026-02-01T12:00:00Z", label: "only the corrected Riyadh move (Jan) is valid" },
  { id: "T12", mode: "valid", t: "2026-07-01T12:00:00Z", label: "rate 150 (carry), deadline 8 Dec, office hours Tuesday" },
  { id: "T13", mode: "valid", t: "2026-08-20T12:00:00Z", label: "rate 180 valid since 1 Aug (learned 10 Sep)" },
  { id: "T14", mode: "valid", t: "2026-09-05T12:00:00Z", label: "Supabase stack valid since 1 Sep (recorded 14 Sep)" },
  { id: "T15", mode: "valid", t: "2026-10-15T12:00:00Z", label: "Reem's team link ended 1 Oct" },
];

export function temporalCases(model: FixtureModel): EvalCase[] {
  return TEMPORAL_POINTS.map((p) => {
    const t = ms(p.t);
    const sys = p.mode === "recorded" ? t : Number.POSITIVE_INFINITY;
    return {
      set: "T",
      id: p.id,
      label: `${p.mode} ${p.t.slice(0, 16)} — ${p.label}`,
      request: { op: "temporal", asOf: p.mode === "recorded" ? { sys: p.t, valid: p.t } : { valid: p.t } },
      expect: { kind: "temporal", versions: expectedKnowledge(model, sys, t), links: expectedLinks(model, sys, t) },
    };
  });
}

/**
 * TD — valid time and record time give different, correct answers. Expected titles are
 * the fixture author's own `time_travel_cases` (written by hand, not by the oracle).
 */
export function divergenceCases(fx: Fixture): EvalCase[] {
  return fx.time_travel_cases.flatMap((c, i) => {
    const id = `TD${String(i + 1).padStart(2, "0")}`;
    return [
      {
        set: "TD" as const, id: `${id}r`, label: `${c.memory} (${c.kind}) as recorded on ${c.t.slice(0, 10)}`,
        request: { op: "temporal" as const, asOf: { sys: c.t, valid: c.t } },
        expect: { kind: "divergence" as const, memory: c.memory, side: "recorded" as const, title: c.as_recorded },
      },
      {
        set: "TD" as const, id: `${id}v`, label: `${c.memory} (${c.kind}) as valid on ${c.t.slice(0, 10)}, known now`,
        request: { op: "temporal" as const, asOf: { valid: c.t } },
        expect: { kind: "divergence" as const, memory: c.memory, side: "valid" as const, title: c.as_valid },
      },
    ];
  });
}

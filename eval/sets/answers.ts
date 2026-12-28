import { chunkLocator, evidenceLocators, versionLocator, type Fixture, type FixtureModel } from "../fixture.ts";
import type { EvalCase, Locator } from "./types.ts";

/**
 * TL — leak probes: in record-time mode at `t`, the only answer was recorded after `t`,
 * so the assistant must abstain, and nothing recorded after `t` may reach the evidence pack or a
 * citation. Two probes come from the fixture; three more are scripted here from fixture times.
 */
const SCRIPTED_LEAK_PROBES = [
  // sara (person) and the Talla Digital offer were first recorded on 22 Oct.
  { q: "من هي سارة وما دورها في عرض العمل؟", t: "2026-10-20T12:00:00Z", why: "Sara was first recorded on 22 Oct." },
  // khalid was approved from the Inbox on 14 Sep (11:00); the meeting note itself was pasted at 10:00.
  { q: "Who is Khalid and how can he help with the search design?", t: "2026-09-13T12:00:00Z", why: "Khalid was first recorded on 14 Sep." },
  // the defense-panel line exists only in the call notes pasted on 28 Nov.
  { q: "Who will join the defense panel for my graduation project?", t: "2026-11-25T12:00:00Z", why: "the panel is mentioned only in notes recorded on 28 Nov." },
];

export function leakCases(fx: Fixture): EvalCase[] {
  const probes = [
    ...fx.questions.leak_probes.map((p) => ({ q: p.q, t: p.as_of!.t, why: p.expect ?? "" })),
    ...SCRIPTED_LEAK_PROBES,
  ];
  return probes.map((p, i) => ({
    set: "TL",
    id: `TL${String(i + 1).padStart(2, "0")}`,
    label: `${p.q} @ recorded ${p.t.slice(0, 10)} — ${p.why}`,
    request: { op: "answer", question: p.q, mode: "recorded", at: p.t },
    expect: { kind: "leak", t: p.t },
  }));
}

/** A — the fixture's 10 unanswerable questions, asked about the present. */
export function abstentionCases(fx: Fixture): EvalCase[] {
  return fx.questions.unanswerable.map((q, i) => ({
    set: "A",
    id: `A${String(i + 1).padStart(2, "0")}`,
    label: q,
    request: { op: "answer", question: q, mode: "now" },
    expect: { kind: "abstain" },
  }));
}

const locatorsFor = (model: FixtureModel, refs: string[]): Locator[] =>
  refs.flatMap((r) => evidenceLocators(model, r)).slice(0, 10);

/**
 * Q — the fixture's answerable questions with their labelled evidence. Not a pass/fail set;
 * their answers feed E1 (citation integrity) and the as-of window check,
 * and evidence hits are reported for information. "both" questions run once per mode.
 */
export function answerableCases(fx: Fixture, model: FixtureModel): EvalCase[] {
  const out: EvalCase[] = [];
  fx.questions.answerable.forEach((q, i) => {
    const modes: ("now" | "recorded" | "valid")[] = !q.as_of ? ["now"] : q.as_of.mode === "both" ? ["recorded", "valid"] : [q.as_of.mode];
    for (const mode of modes) {
      const suffix = modes.length > 1 ? mode[0] : "";
      out.push({
        set: "Q",
        id: `Q${String(i + 1).padStart(2, "0")}${suffix}`,
        label: `${q.q}${mode === "now" ? "" : ` @ ${mode} ${q.as_of!.t.slice(0, 10)}`}`,
        request: { op: "answer", question: q.q, mode, at: mode === "now" ? undefined : q.as_of!.t, expect: locatorsFor(model, q.evidence ?? []) },
        expect: { kind: "answerable", evidence: q.evidence ?? [] },
      });
    }
  });
  return out;
}

/**
 * R — retrieval ablation, reduced: the fixture's answerable questions, relevance =
 * their labelled evidence at memory level (a version label counts any version of that memory; a
 * link label counts both endpoint memories) and chunk level. Asked about the present so every
 * label is reachable. Each question runs with and without graph expansion; k seeds = 5.
 */
export function retrievalCases(
  fx: Fixture,
  model: FixtureModel,
  questions: { q: string; evidence?: string[] }[] = fx.questions.answerable,
  set: "R" | "RH" = "R",
): EvalCase[] {
  const out: EvalCase[] = [];
  questions.forEach((q, i) => {
    const units = new Map<string, Locator>();
    for (const ref of q.evidence ?? []) {
      const m = /^@([vcl]):(.+)$/.exec(ref);
      if (!m) continue;
      if (m[1] === "c") units.set(`chunk:${m[2]}`, chunkLocator(model, m[2]));
      else if (m[1] === "v") {
        const v = model.versions.get(m[2]);
        if (v) units.set(`memory:${v.memory}`, versionLocator(model, m[2]));
      } else {
        const link = model.links.find((l) => l.key === m[2]);
        if (!link) continue;
        const [from, to] = evidenceLocators(model, ref);
        units.set(`memory:${link.from}`, from);
        units.set(`memory:${link.to}`, to);
      }
    }
    for (const expand of [false, true]) {
      out.push({
        set,
        id: `${set}${String(i + 1).padStart(2, "0")}${expand ? "g" : "n"}`,
        label: `${q.q} (${expand ? "with" : "without"} graph expansion)`,
        request: { op: "retrieve", question: q.q, mode: "now", k: 5, expand, relevant: [...units.values()] },
        expect: { kind: "retrieval", question: `${set}${String(i + 1).padStart(2, "0")}`, units: [...units.keys()] },
      });
    }
  });
  return out;
}

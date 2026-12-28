import type { ReactNode } from "react";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { ClaimList, type ClaimLabels } from "@/components/evidence/ClaimList";
import { SectionHead } from "@/components/ui/State";
import { Icon } from "@/components/ui/Icon";
import { context } from "@/lib/memory/service";
import { llmConfigured } from "@/lib/ai/llm";
import { dateLocale, type Locale } from "@/lib/i18n/config";
import type { Dictionary } from "@/lib/i18n/get-dictionary";
import type { SourceRef } from "@/lib/assistant/answer";
import type { CitationCheck } from "@/lib/evidence/types";
import { callsRemaining, callsUsed, nextAction, progress, resumable } from "@/lib/council/plan";
import { roomOf, type ReviewLite, type SeatKey } from "@/lib/council/room";
import { ADVISORS, LIGHT_CALLS, MAX_CALLS, modeOf, type AdvisorRole, type Assessment, type DisagreementMap, type PromptInputs, type Review, type Synthesis, type TurnContent, shownTurn, turnState } from "@/lib/council/protocol";
import { checkRefs, checkSynthesis, loadSession, loadSnapshotRecords, okTurn, snapshotOf, toLite, type TurnRecord } from "@/lib/council/service";
import { organizeResult, plainText as P } from "@/lib/council/result";
import { CouncilStage } from "./CouncilStage";
import { ResumeButton } from "./ResumeButton";
import { DecisionPanel } from "./DecisionPanel";
import { RestartForm } from "./RestartForm";
import { ConfirmAction } from "@/components/memory/ConfirmAction";
import { deleteSessionAction } from "@/lib/council/actions";

const fill = (s: string, vars: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k) => String(vars[k] ?? ""));

type C = Dictionary["council"];

export async function SessionView({ id, locale, t, autoStart, reused = false }: { id: string; locale: Locale; t: Dictionary; autoStart: boolean; reused?: boolean }) {
  if (!z.string().uuid().safeParse(id).success) notFound();
  const ctx = await context();
  const loaded = await loadSession(ctx, id);
  if (!loaded) notFound();
  const { session, turns, proposal } = loaded;
  const c = t.council;
  const records = await loadSnapshotRecords(ctx, session);
  const refs = snapshotOf(session);
  const lite = toLite(session, turns, proposal);
  const action = nextAction(lite.s, lite.t, lite.p);
  const steps = progress(lite.s, lite.t, lite.p);
  const mode = modeOf(session.token_budget);
  const seated = lite.s.advisors ?? ADVISORS;
  const fmt = new Intl.DateTimeFormat(dateLocale[locale], { dateStyle: "medium", timeStyle: "short", timeZone: "UTC" });
  const num = new Intl.NumberFormat("en-GB");

  const sources: SourceRef[] = refs.map((r) => {
    const rec = records.get(`${r.type}:${r.id}`);
    return { type: r.type, id: r.id, memoryId: rec?.memoryId ?? null, sourceId: rec?.sourceId ?? null, title: rec?.title ?? c.evidenceGone };
  });
  // A resumed step has two turns (the failed call, then the retry): show the one that succeeded,
  // else the latest — never the old failure next to a stored, valid result.
  const byTurn = (step: number) => {
    const by = new Map<string, typeof turns>();
    for (const x of turns) if (x.step === step) by.set(x.advisor as string, [...(by.get(x.advisor as string) ?? []), x]);
    return new Map([...by].map(([a, xs]) => [a, shownTurn(xs)!]));
  };
  const step2 = byTurn(2);
  const step3 = byTurn(3);
  const mapTurn = shownTurn(turns.filter((x) => x.step === 4));
  const chairTurn = shownTurn(turns.filter((x) => x.step === 5));
  const advisorOfTurn = new Map([...step2].map(([advisor, x]) => [x.id, advisor as AdvisorRole]));
  const synthesis = chairTurn ? okTurn<Synthesis>(chairTurn) : null;
  const claimLabels: ClaimLabels = {
    evidence: t.evidence, citation: t.assistant.citation, openMemory: t.assistant.openMemory, openSource: t.assistant.openSource, cite: t.assistant.cite,
    check: t.assistant.check, support: t.assistant.support, downgraded: t.assistant.downgraded, supportDowngrade: t.assistant.supportDowngrade,
    provenance: t.assistant.provenance,
  };
  const proposalPayload = proposal && !proposal.redacted_at ? (proposal.payload as { title?: string; content?: string }) : null;

  // ── The room: derived from stored turns only ──
  const reviews: ReviewLite[] = [...step3].flatMap(([a, x]) => {
    const ok = okTurn<Review>(x);
    if (!ok) return [];
    const peer = ok.inputs?.peers.find((p) => p.label === ok.output.strongest_opposing.peer);
    return [{ advisor: a as AdvisorRole, towards: (peer && advisorOfTurn.get(peer.turn_id)) ?? null, response: ok.output.response }];
  });
  const mapOk = mapTurn ? okTurn<DisagreementMap>(mapTurn) : null;
  const decided = session.status === "decided" ? (session.decision_memory_id ? "approved" : "rejected") : null;
  const room = roomOf(lite.s, lite.t, lite.p, {
    evidence: refs.length,
    reviews,
    map: mapOk ? { agreements: mapOk.output.agreements.length, disagreements: mapOk.output.disagreements.length } : null,
    decided,
  });
  const failedTurn = [...turns].reverse().find((x) => turnState(x.content) === "failed");
  const canResume = resumable(lite.s, lite.t, lite.p);
  // A resumed light session may pass its planned 4 calls (never the hard bound of 10): show the bound it is under.
  const maxCalls = mode === "light" && callsUsed(lite.t) <= LIGHT_CALLS ? LIGHT_CALLS : MAX_CALLS;
  const names: Record<SeatKey, string> = { ...c.personas };
  const roles: Record<SeatKey, string> = { strategic: c.advisors.strategic[0], technical: c.advisors.technical[0], critical: c.advisors.critical[0], creative: c.advisors.creative[0], chair: c.chairRole[0] };
  const centreText = fill(c.room.centre[room.centre], { count: refs.length });

  const panels: Partial<Record<SeatKey, ReactNode>> = {};
  for (const a of seated) {
    const turn = step2.get(a);
    const ok = turn ? okTurn<Assessment>(turn) : null;
    const rTurn = step3.get(a);
    const rOk = rTurn ? okTurn<Review>(rTurn) : null;
    const peer = rOk?.inputs?.peers.find((p) => p.label === rOk.output.strongest_opposing.peer);
    const author = peer ? advisorOfTurn.get(peer.turn_id) : undefined;
    panels[a] = (
      <div className="cr-panel" data-advisor={a}>
        <p className="cr-seat-q">{c.advisors[a][1]}</p>
        {!turn ? (
          <p className="cr-wait label">{c.seatWaiting}</p>
        ) : !ok ? (
          <TurnProblem turn={turn} c={c} />
        ) : (
          <>
            <Field label={c.position}>
              <p dir="auto">{P(ok.output.position)}</p>
            </Field>
            <Field label={c.arguments}>
              <ol className="cr-args">
                {ok.output.arguments.map((g, i) => (
                  <li key={i}>
                    <p dir="auto">{P(g.text)}</p>
                    <Refs checks={checkRefs(g.citations, records)} locale={locale} t={t} />
                  </li>
                ))}
              </ol>
            </Field>
            <Field label={c.keyAssumption}>
              <p dir="auto">{P(ok.output.key_assumption)}</p>
            </Field>
            <Field label={c.wouldChange}>
              <p dir="auto">{P(ok.output.would_change_mind)}</p>
            </Field>
            {ok.inputs && <Inputs inputs={ok.inputs} c={c} isolated />}
          </>
        )}
        {rTurn && (
          <div className="cr-panel-review">
            <h3 className="label">{c.crossReview}</h3>
            {!rOk ? (
              <TurnProblem turn={rTurn} c={c} />
            ) : (
              <>
                <Field label={c.strongestOpposing}>
                  <p className="cr-peer label">
                    {fill(c.peer, { label: c.peerLetters[rOk.output.strongest_opposing.peer] })}
                    {author && <> · {c.personas[author]}</>}
                  </p>
                  <p dir="auto">{P(rOk.output.strongest_opposing.argument)}</p>
                </Field>
                <p className="cr-verdict" data-response={rOk.output.response}>
                  {rOk.output.response === "concede" ? c.concede : c.rebut}
                </p>
                <p dir="auto">{P(rOk.output.reasoning)}</p>
                <Refs checks={checkRefs(rOk.output.citations, records)} locale={locale} t={t} />
                <Field label={c.updatedPosition}>
                  <p dir="auto">{P(rOk.output.updated_position)}</p>
                </Field>
                {rOk.inputs && <Inputs inputs={rOk.inputs} c={c} />}
              </>
            )}
            <p className="field-hint">{c.anonymityNote}</p>
          </div>
        )}
      </div>
    );
  }
  panels.chair = (
    <div className="cr-panel" data-advisor="chair">
      <p className="cr-seat-q">{c.chairRole[1]}</p>
      {!chairTurn ? (
        <p className="cr-wait label">{c.seatWaiting}</p>
      ) : !synthesis ? (
        <TurnProblem turn={chairTurn} c={c} />
      ) : (
        <>
          <Field label={c.recommendation}>
            <p dir="auto">{P(synthesis.output.recommendation)}</p>
          </Field>
          <a href="#cr-syn" className="btn btn-line">
            {c.room.toSynthesis}
          </a>
        </>
      )}
      <p className="field-hint">{c.synthesisNote}</p>
    </div>
  );

  return (
    <>
      <header className="page-head cr-head enter">
        <p className="page-eyebrow">
          <Link href={`/${locale}/council`} className="cr-back">
            <Icon name="arrow" />
            {c.back}
          </Link>
          <span className="label">{c.status[session.status as keyof C["status"]] ?? session.status}</span>
          <bdi className="label cr-date">{fmt.format(new Date(session.created_at))}</bdi>
          {mode === "light" && <span className="label cr-mode">{c.modes.badge}</span>}
        </p>
        <h1 className="display display-md cr-question" dir="auto">
          {session.question}
        </h1>
      </header>
      {reused && (
        <div className="cr-notice" role="status">
          <p>{c.reused}</p>
          <RestartForm question={session.question} locale={locale} label={c.runFresh} mode={mode} fresh />
        </div>
      )}

      <CouncilStage
        key={session.status}
        room={room}
        panels={panels}
        synthesisHref={synthesis ? "#cr-syn" : null}
        roomLabels={{
          label: c.room.label, hint: c.room.hint, close: c.room.close, seat: c.room.seat, reviewed: c.room.reviewed,
          centre: centreText, names, roles, noWebgl: c.room.noWebgl,
        }}
        runner={{
          sessionId: session.id, locale, autoStart, next: action.kind, halted: action.kind === "halt" ? action.reason : null,
          aiConfigured: llmConfigured(ctx.user.id), steps, stepNames: c.steps.map(([name]) => name),
          labels: { progress: c.progress, run: c.run, halted: c.halted },
        }}
      >
        {/* A stopped session says where and why, keeps what was done, and offers the one honest way on. */}
        {action.kind === "halt" && action.reason !== "redacted" && (
          <section className="cr-failed" aria-labelledby="cr-failed-title">
            <h2 id="cr-failed-title" className="label" data-tone="error">
              {fill(c.failedPanel.title, { step: failedTurn ? c.steps[failedTurn.step - 1][0] : (c.steps.find((_, i) => steps[i]?.state === "halted")?.[0] ?? "") })}
            </h2>
            <p>{failedTurn ? c.failure[failureOf(failedTurn)] : c.halted[action.reason]}</p>
            <p className="cr-muted">{fill(c.failedPanel.kept, { done: turns.filter((x) => turnState(x.content) === "ok").length })}</p>
            {canResume ? (
              <>
                <ResumeButton sessionId={session.id} label={c.failedPanel.resume} working={c.failedPanel.resuming} failed={c.failedPanel.resumeFailed} />
                <p className="field-hint">{fill(c.failedPanel.resumeHint, { total: callsUsed(lite.t) + callsRemaining(lite.s, lite.t), max: MAX_CALLS })}</p>
              </>
            ) : (
              <>
                <p className="field-hint">{c.failedPanel.noRoom}</p>
                <RestartForm question={session.question} locale={locale} label={c.restart} mode={mode} />
              </>
            )}
          </section>
        )}
      </CouncilStage>

      {/* Result and decision, one reading surface (progressive disclosure). Only a stored,
          schema-valid synthesis is shown; it is organised in code (lib/council/result), never
          re-summarised by a model. First: the recommendation as a headline with at most two lines,
          up to three reasons, the key agreement and disagreement, what is missing or assumed, and
          the decision itself. Everything else stays one click away, nothing is dropped. */}
      {synthesis && (() => {
        const decisionTitle = proposalPayload?.title ?? synthesis.output.decision?.title ?? null;
        const view = organizeResult({
          recommendation: synthesis.output.recommendation,
          decisionTitle,
          claims: checkSynthesis(synthesis.output.claims, records),
          whatWouldChange: synthesis.output.what_would_change,
          map: mapOk?.output ?? null,
        });
        const fullFold = view.explanationClipped || view.explanation.length > 110;
        const more = view.rest.reasons.length + view.rest.open.length + view.rest.missing.length + view.rest.assumptions.length + view.rest.whatWouldChange.length;
        return (
          <section aria-labelledby="cr-syn-h" id="cr-syn" className="cr-section cr-synthesis paper">
            <SectionHead id="cr-syn-h" label={c.result} />
            <p className="label">{c.recommendation}</p>
            <h2 className="cr-headline" dir="auto">
              {view.headline}
            </h2>
            {view.explanation && (
              <p className="cr-explain" dir="auto">
                {view.explanation}
              </p>
            )}
            {fullFold && (
              <details className="fold cr-fold-inline">
                <summary>{c.fullRecommendation}</summary>
                <p dir="auto">{view.rest.recommendation}</p>
              </details>
            )}

            {view.reasons.length > 0 && (
              <>
                <h3 className="label">{c.reasoning}</h3>
                <ClaimList claims={view.reasons} sources={sources} locale={locale} labels={claimLabels} />
              </>
            )}

            {(view.agree || view.differ) && (
              <>
                <h3 className="label">{c.keyPoints}</h3>
                <dl className="cr-key">
                  {view.agree && (
                    <div>
                      <dt>{c.agreements}</dt>
                      <dd dir="auto">{view.agree}</dd>
                    </div>
                  )}
                  {view.differ && (
                    <div data-tone="differ">
                      <dt>{c.disagreements}</dt>
                      <dd dir="auto">
                        {view.differ.point}
                        {view.differ.positions && <span className="cr-muted"> — {view.differ.positions}</span>}
                      </dd>
                    </div>
                  )}
                </dl>
              </>
            )}

            {(view.missing.length > 0 || view.assumptions.length > 0) && (
              <>
                <h3 className="label">{c.gaps}</h3>
                <dl className="cr-key cr-gaps">
                  {view.missing.length > 0 && (
                    <div>
                      <dt>{c.missingInfo}</dt>
                      <dd>
                        <ul className="cr-list">
                          {view.missing.map((x, i) => (
                            <li key={i} dir="auto">{x}</li>
                          ))}
                        </ul>
                      </dd>
                    </div>
                  )}
                  {view.assumptions.length > 0 && (
                    <div>
                      <dt>{c.unresolved}</dt>
                      <dd>
                        <ul className="cr-list">
                          {view.assumptions.map((x, i) => (
                            <li key={i} dir="auto">{x}</li>
                          ))}
                        </ul>
                      </dd>
                    </div>
                  )}
                </dl>
              </>
            )}

            <details className="fold cr-analysis">
              <summary>
                {c.analysis}
                {more > 0 && <span className="cr-muted latin"> ({more})</span>}
              </summary>
              {view.rest.reasons.length > 0 && (
                <>
                  <h3 className="label">{c.moreReasons}</h3>
                  <ClaimList claims={view.rest.reasons} sources={sources} locale={locale} labels={claimLabels} />
                </>
              )}
              {view.rest.open.length > 0 && (
                <>
                  <h3 className="label">{c.toVerify}</h3>
                  <ClaimList claims={view.rest.open} sources={sources} locale={locale} labels={claimLabels} />
                </>
              )}
              {(view.rest.missing.length > 0 || view.rest.assumptions.length > 0) && (
                <>
                  <h3 className="label">{c.moreGaps}</h3>
                  <ul className="cr-list">
                    {[...view.rest.missing, ...view.rest.assumptions].map((x, i) => (
                      <li key={i} dir="auto">{x}</li>
                    ))}
                  </ul>
                </>
              )}
              <h3 className="label">{c.whatWouldChange}</h3>
              <ul className="cr-list">
                {view.rest.whatWouldChange.map((w, i) => (
                  <li key={i} dir="auto">{w}</li>
                ))}
              </ul>
              {mapTurn && (
                <a href="#cr-map" className="btn btn-quiet">
                  {c.fullMap}
                </a>
              )}
              <h3 className="label">{c.howChecked}</h3>
              <p className="field-hint">{c.synthesisNote}</p>
              <p className="cr-note">{c.layer2Note}</p>
            </details>

            {/* Your decision, on the same surface: the headline above is the decision's title. */}
            {(proposal || session.status === "decided") && (
              <div className="cr-decision" aria-labelledby="cr-decision">
                <h3 id="cr-decision" className="label">{c.decision.label}</h3>
                {session.status === "decided" ? (
                  session.decision_memory_id ? (
                    <div className="cr-outcome" data-outcome="approved">
                      <p>{c.decision.approved}</p>
                      <Link href={`/${locale}/memories/${session.decision_memory_id}`} className="btn btn-line">
                        {c.decision.openMemory}
                      </Link>
                    </div>
                  ) : (
                    <p className="cr-outcome" data-outcome="rejected">
                      {c.decision.rejected}
                    </p>
                  )
                ) : proposal?.redacted_at ? (
                  <p className="cr-outcome">{c.decision.removed}</p>
                ) : proposal?.status === "pending" && proposalPayload ? (
                  <DecisionPanel
                    sessionId={session.id}
                    initialTitle={P(proposalPayload.title ?? "")}
                    initialContent={P(proposalPayload.content ?? "")}
                    batchHref={proposal.batch_id ? `/${locale}/inbox?batch=${proposal.batch_id}` : null}
                    labels={c.decision}
                  />
                ) : null}
              </div>
            )}
          </section>
        );
      })()}

      {/* Frame, evidence and the disagreement map: available, folded. */}
      <details className="fold cr-section">
        <summary>
          {c.frameLabel} · {c.evidenceLabel} <span className="latin">({refs.length})</span>
        </summary>
        {session.frame ? (
          <div className="cr-frame">
            <p className="cr-frame-text" dir="auto">
              {session.frame}
            </p>
            <p className="field-hint">{c.frameNote}</p>
          </div>
        ) : (
          <p className="cr-wait label">{c.seatWaiting}</p>
        )}
        {session.frame && (
          <div className="cr-evidence">
            {refs.length === 0 ? (
              <p className="cr-muted">{c.evidenceEmpty}</p>
            ) : (
              <ol className="cr-pack">
                {sources.map((s, i) => (
                  <li key={`${s.type}:${s.id}`}>
                    <span className="index latin" aria-hidden="true">
                      {String(i + 1).padStart(2, "0")}
                    </span>
                    <EvidenceLink locale={locale} src={s} gone={!records.has(`${s.type}:${s.id}`)} goneLabel={c.evidenceGone} />
                  </li>
                ))}
              </ol>
            )}
            <p className="field-hint">{c.evidenceNote}</p>
          </div>
        )}
      </details>
      {mapTurn && (
        <details className="fold cr-section" id="cr-map">
          <summary>
            {c.map}
            {mapOk && <span className="cr-muted"> · {fill(c.room.map, { agree: mapOk.output.agreements.length, disagree: mapOk.output.disagreements.length })}</span>}
          </summary>
          <MapView turn={mapTurn} c={c} />
        </details>
      )}

      {/* Session details: mode and the bounded spend of this session. */}
      <details className="fold cr-section cr-session-details">
        <summary>{c.sessionDetails}</summary>
        <dl className="cr-details">
          <div>
            <dt className="label">{c.modes.legend}</dt>
            <dd>{mode === "light" ? c.modes.light : c.modes.full}</dd>
          </div>
          <div>
            <dt className="label">{c.budget.calls}</dt>
            <dd className="latin">
              {callsUsed(lite.t)} / {maxCalls}
            </dd>
          </div>
          <div>
            <dt className="label">{c.budget.tokens}</dt>
            <dd className="latin">
              {num.format(session.tokens_used)} / {num.format(session.token_budget)}
            </dd>
          </div>
        </dl>
        <p className="field-hint">{c.bounded}</p>
      </details>

      {/* Permanent deletion (destructive → explicit confirm) */}
      <section aria-labelledby="cr-danger" className="cr-section cr-danger">
        <SectionHead id="cr-danger" label={c.danger.label} />
        <p className="field-hint">{c.danger.text}</p>
        <ConfirmAction
          action={deleteSessionAction}
          hidden={{ id: session.id, confirm: "delete", lang: locale }}
          trigger={c.danger.open}
          title={c.danger.title}
          text={c.danger.text}
          note={c.danger.note}
          confirm={c.danger.confirm}
          cancel={c.danger.cancel}
          errors={c.danger.errors}
          triggerClassName="btn btn-line mem-danger-trigger"
        />
      </section>
    </>
  );
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="cr-field">
      <p className="label">{label}</p>
      {children}
    </div>
  );
}

function failureOf(turn: TurnRecord): keyof C["failure"] {
  const content = turn.content as unknown as TurnContent;
  return "failure" in content ? (content.failure as keyof C["failure"]) : "upstream";
}

function TurnProblem({ turn, c }: { turn: TurnRecord; c: C }) {
  const content = turn.content as unknown as TurnContent;
  if ("redacted" in content) return <p className="cr-muted">{c.redactedTurn}</p>;
  const reason = "failure" in content ? (content.failure as keyof C["failure"]) : "upstream";
  return (
    <p className="cr-muted" data-tone="error">
      {c.seatFailed} {c.failure[reason] ?? ""}
    </p>
  );
}

/** What this call was given, by id: evidence count, peers, prompt fingerprint. */
function Inputs({ inputs, c, isolated }: { inputs: PromptInputs; c: C; isolated?: boolean }) {
  return (
    <p className="cr-inputs">
      {isolated && inputs.peers.length === 0 && <span>{fill(c.isolationNote, { count: inputs.evidence.length })} </span>}
      <span title={inputs.prompt_sha256}>
        {c.fingerprint} <span className="latin">{inputs.prompt_sha256.slice(0, 12)}</span>
      </span>
    </p>
  );
}

function EvidenceLink({ locale, src, gone, goneLabel }: { locale: string; src: SourceRef; gone: boolean; goneLabel: string }) {
  if (gone) return <span className="cr-muted">{goneLabel}</span>;
  const href = src.memoryId ? `/${locale}/memories/${src.memoryId}` : src.sourceId ? `/${locale}/inbox?source=${src.sourceId}` : null;
  return href ? (
    <Link href={href} dir="auto" className="cr-evidence-link">
      {src.title || "—"}
    </Link>
  ) : (
    <span dir="auto">{src.title || "—"}</span>
  );
}

function Refs({ checks, locale, t }: { checks: CitationCheck[]; locale: string; t: Dictionary }) {
  if (checks.length === 0) return null;
  return (
    <ul className="cr-refs">
      {checks.map((x, i) => {
        const src: SourceRef = { type: x.type, id: x.id, memoryId: x.record?.memoryId ?? null, sourceId: x.record?.sourceId ?? null, title: x.record?.title ?? "" };
        return (
          <li key={i} data-ok={x.ok ? "1" : "0"}>
            {x.ok ? (
              <EvidenceLink locale={locale} src={src} gone={false} goneLabel="" />
            ) : (
              <span className="cr-muted">{t.assistant.check[x.failure ?? "not_found"]}</span>
            )}
            {x.ok && x.quote && (
              <q className="cr-quote" dir="auto">
                {x.quote}
              </q>
            )}
          </li>
        );
      })}
    </ul>
  );
}

function MapView({ turn, c }: { turn: TurnRecord; c: C }) {
  const ok = okTurn<DisagreementMap>(turn);
  if (!ok) return <TurnProblem turn={turn} c={c} />;
  const m = ok.output;
  const list = (xs: string[]) =>
    xs.length === 0 ? (
      <p className="cr-muted">{c.none}</p>
    ) : (
      <ul className="cr-list">
        {xs.map((x, i) => (
          <li key={i} dir="auto">
            {P(x)}
          </li>
        ))}
      </ul>
    );
  return (
    <div className="cr-map">
      <div>
        <h3 className="label">{c.agreements}</h3>
        {list(m.agreements)}
      </div>
      <div>
        <h3 className="label">{c.disagreements}</h3>
        {m.disagreements.length === 0 ? (
          <p className="cr-muted">{c.none}</p>
        ) : (
          <ul className="cr-list">
            {m.disagreements.map((d, i) => (
              <li key={i}>
                <p dir="auto">{P(d.point)}</p>
                {d.positions && (
                  <p className="cr-muted" dir="auto">
                    {P(d.positions)}
                  </p>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
      <div>
        <h3 className="label">{c.unresolved}</h3>
        {list(m.unresolved_assumptions)}
      </div>
      <div>
        <h3 className="label">{c.missingInfo}</h3>
        {list(m.missing_information)}
      </div>
    </div>
  );
}


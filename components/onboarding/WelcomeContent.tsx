import type { CSSProperties, ReactNode } from "react";
import { LinkButton } from "@/components/ui/Button";
import { EmptyState, ErrorState } from "@/components/ui/State";
import { fmt } from "@/components/inbox/format";
import type { BrainNode } from "@/components/brain/types";
import { llmConfigured } from "@/lib/ai/llm";
import { buildGraph } from "@/lib/graph/model";
import { getBatch, type BatchView } from "@/lib/ingest/queries";
import { dateLocale, type Locale } from "@/lib/i18n/config";
import type { Dictionary } from "@/lib/i18n/get-dictionary";
import { MemoryError } from "@/lib/memory/errors";
import * as memory from "@/lib/memory/service";
import { loadOnboarding, recordedSince, type OnboardingProfile } from "@/lib/onboarding/service";
import { revealPlan } from "@/lib/onboarding/reveal";
import { isFinished, STEPS, stepIndex, stepStatus, type OnboardingState, type Step } from "@/lib/onboarding/state";
import { BrainStep } from "./BrainStep";
import { GoalsStep } from "./GoalsStep";
import { ImportStep } from "./ImportStep";
import { IntroStep } from "./IntroStep";
import { ReviewStep } from "./ReviewStep";
import { StepControls } from "./StepControls";
import { StepFocus } from "./StepFocus";
import { StepRestart } from "./StepRestart";
import "@/app/styles/inbox.css";
import "@/app/styles/brain.css";
import "@/app/styles/onboarding.css";

const pad = (n: number) => String(n).padStart(2, "0");
/** Margin for clock differences between the app server (started_at) and the database (created_at). */
const CLOCK_MARGIN_MS = 60_000;

/**
 * Per-user onboarding content. Reads the session and profiles.onboarding_state at request
 * time inside the page's <Suspense> boundary; the stored step decides what renders, so a reload
 * resumes at the same step. Step changes are Server Actions that save the state and
 * refresh this tree.
 */
export async function WelcomeContent({ locale, t }: { locale: Locale; t: Dictionary }) {
  const O = t.onboarding;
  const ctx = await memory.context();
  let profile: OnboardingProfile;
  try {
    profile = await loadOnboarding(ctx);
  } catch {
    return <ErrorState title={O.loadError} />;
  }
  const { state } = profile;

  if (isFinished(state)) {
    return (
      <>
        <Progress state={state} labels={O} locale={locale} />
        <section className="onb-step onb-finished" aria-labelledby="onb-step-title" data-step="finished">
          <h1 id="onb-step-title" tabIndex={-1} className="display display-md">
            {O.finished.title}
          </h1>
          <p className="lede">{O.finished.text}</p>
          <div className="onb-finished-actions">
            <LinkButton id="onb-go-today" href={`/${locale}`} variant="solid">
              {O.finished.today}
            </LinkButton>
            <LinkButton href={`/${locale}/brain`} variant="line">
              {O.finished.brain}
            </LinkButton>
          </div>
          <StepRestart step={state.step} locale={locale} label={O.finished.restart} failed={O.actions.failed} />
        </section>
      </>
    );
  }

  const step = state.step;
  const head = O[step];
  return (
    <>
      <Progress state={state} labels={O} locale={locale} />
      <StepFocus step={step} />
      <section className="onb-step" aria-labelledby="onb-step-title" data-step={step}>
        <header className="onb-step-head">
          <h1 id="onb-step-title" tabIndex={-1} className="display display-md">
            {head.title}
          </h1>
          <p className="lede">{head.lede}</p>
        </header>
        {await stepBody(step, { ctx, state, profile, locale, t })}
      </section>
      <p className="field-hint onb-skip-note">{O.skipNote}</p>
    </>
  );
}

type BodyArgs = { ctx: memory.Ctx; state: OnboardingState; profile: OnboardingProfile; locale: Locale; t: Dictionary };

async function stepBody(step: Step, { ctx, state, profile, locale, t }: BodyArgs): Promise<ReactNode> {
  const O = t.onboarding;
  const ai = llmConfigured(ctx.user.id);
  switch (step) {
    case "intro":
      return (
        <IntroStep
          locale={locale}
          labels={O}
          inbox={t.inbox}
          ai={ai}
          defaultLanguage={profile.locale ?? locale}
          alreadyDone={state.completed.includes("intro") || state.batchIds.length > 0}
        />
      );
    case "goals":
      return <GoalsStep locale={locale} labels={O} alreadyDone={state.completed.includes("goals")} />;
    case "import": {
      // The intro produces at most one batch; any further batch came from this step.
      const introBatches = state.completed.includes("intro") ? 1 : 0;
      return <ImportStep locale={locale} labels={O} inbox={t.inbox} ai={ai} alreadyDone={state.completed.includes("import") || state.batchIds.length > introBatches} />;
    }
    case "review": {
      // getBatch reads as the user (RLS): ids that are not theirs simply come back empty.
      const batches = (await Promise.all(state.batchIds.map((id) => getBatch(ctx, id).catch(() => null)))).filter(
        (b): b is BatchView => b !== null && b.items.length > 0,
      );
      if (batches.length === 0) {
        return (
          <div className="onb-body">
            <EmptyState title={O.review.emptyTitle} text={O.review.emptyText} />
            <StepControls step="review" locale={locale} labels={O} />
          </div>
        );
      }
      return <ReviewStep locale={locale} labels={O} inbox={t.inbox} batches={batches} />;
    }
    case "brain":
      return brainBody({ ctx, state, locale, t });
  }
}

async function brainBody({ ctx, state, locale, t }: Omit<BodyArgs, "profile">): Promise<ReactNode> {
  const O = t.onboarding;
  let knowledge: Awaited<ReturnType<typeof memory.knowledgeAt>>;
  let links: Awaited<ReturnType<typeof memory.linksAt>>;
  let recorded: Map<string, string>;
  const since = state.started_at ? new Date(Date.parse(state.started_at) - CLOCK_MARGIN_MS).toISOString() : null;
  try {
    [knowledge, links, recorded] = await Promise.all([memory.knowledgeAt(ctx), memory.linksAt(ctx), recordedSince(ctx, since)]);
  } catch (e) {
    if (e instanceof MemoryError) {
      return (
        <div className="onb-body">
          <ErrorState title={O.brain.loadError} />
          <StepControls step="brain" locale={locale} labels={O} continueLabel={O.actions.finish} />
        </div>
      );
    }
    throw e;
  }
  const model = buildGraph(knowledge, links);
  if (model.nodes.length === 0) {
    return (
      <div className="onb-body">
        <EmptyState title={O.brain.emptyTitle} text={O.brain.emptyText} />
        <StepControls step="brain" locale={locale} labels={O} continueLabel={O.actions.finish} />
      </div>
    );
  }
  const day = new Intl.DateTimeFormat(dateLocale[locale], { dateStyle: "medium", timeZone: "UTC" });
  const nodes: BrainNode[] = model.nodes.map((n) => ({
    ...n,
    validFromLabel: day.format(new Date(n.validFrom)),
    validToLabel: n.validTo ? day.format(new Date(n.validTo)) : null,
    recordedLabel: day.format(new Date(n.recordedAt)),
  }));
  const plan = revealPlan(nodes, model.edges, recorded, since);
  return (
    <>
      {model.total > model.nodes.length && (
        <p className="field-hint">{fmt(O.brain.capped, { shown: model.nodes.length, total: model.total }, locale)}</p>
      )}
      <BrainStep locale={locale} labels={O} brain={t.brain} model={{ ...model, nodes }} plan={plan} />
    </>
  );
}

/** Brass "01 / 05", the five steps with their status, a hairline progress line, and a polite announcement. */
function Progress({ state, labels: O, locale }: { state: OnboardingState; labels: Dictionary["onboarding"]; locale: Locale }) {
  const finished = isFinished(state);
  const current = stepIndex(state.step);
  const decided = STEPS.filter((s) => state.completed.includes(s) || state.skipped.includes(s)).length;
  const progress = finished ? 1 : decided / STEPS.length;
  const announce = finished ? O.finished.title : fmt(O.stepOf, { n: current + 1, m: STEPS.length, name: O.steps[state.step] }, locale);
  return (
    <header className="onb-head">
      <p className="onb-eyebrow">
        <span className="index latin" aria-hidden="true">
          {finished ? `${pad(STEPS.length)} / ${pad(STEPS.length)}` : `${pad(current + 1)} / ${pad(STEPS.length)}`}
        </span>
        <span className="label">{O.eyebrow}</span>
      </p>
      <ol className="onb-progress" aria-label={O.progressLabel}>
        {STEPS.map((s, i) => {
          const status = stepStatus(state, s);
          return (
            <li key={s} className="onb-progress-step" data-status={status} aria-current={status === "current" ? "step" : undefined}>
              <span className="index latin" aria-hidden="true">
                {pad(i + 1)}
              </span>
              <span className="onb-progress-name">{O.steps[s]}</span>
              <span className="label onb-progress-status">{O.status[status]}</span>
            </li>
          );
        })}
      </ol>
      <div className="onb-line" style={{ "--progress": progress } as CSSProperties} aria-hidden="true" />
      <p className="sr-only" aria-live="polite" aria-atomic="true">
        {announce}
      </p>
    </header>
  );
}

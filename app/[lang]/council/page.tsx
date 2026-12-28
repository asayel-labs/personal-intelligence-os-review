import { Suspense } from "react";
import { PageHeader } from "@/components/ui/PageHeader";
import { LoadingState, SectionHead } from "@/components/ui/State";
import { NewSessionForm } from "@/components/council/NewSessionForm";
import { DecisionLog } from "@/components/council/DecisionLog";
import { EntryRoom } from "@/components/council/room/EntryRoom";
import { getDictionary, getLocale } from "@/lib/i18n/get-dictionary";
import "../../styles/council.css";

export async function generateMetadata() {
  return { title: (await getDictionary()).nav.council };
}

export default async function CouncilPage({ searchParams }: PageProps<"/[lang]/council">) {
  const [t, locale] = await Promise.all([getDictionary(), getLocale()]);
  const c = t.council;
  return (
    <div className="page container council council-entry">
      <PageHeader term={t.terms.council} title={c.title} />
      <Suspense fallback={null}>
        {searchParams.then((sp) =>
          sp.deleted === "1" ? (
            <p className="cr-notice" role="status">
              {c.danger.deleted}
            </p>
          ) : null,
        )}
      </Suspense>

      <EntryRoom
        label={c.room.label}
        names={c.personas}
        roles={{ strategic: c.advisors.strategic[0], technical: c.advisors.technical[0], critical: c.advisors.critical[0], creative: c.advisors.creative[0], chair: c.chairRole[0] }}
      />

      <NewSessionForm
        locale={locale}
        labels={{
          questionLabel: c.questionLabel, questionPlaceholder: c.questionPlaceholder, questionHint: c.questionHint,
          submit: c.submit, submitting: c.submitting, errors: c.errors, modes: c.modes,
        }}
      />

      <section aria-labelledby="c-log" className="council-block">
        <SectionHead id="c-log" label={c.decisionLog} />
        <Suspense fallback={<LoadingState label={t.states.loading} lines={4} />}>
          <DecisionLog locale={locale} t={t} />
        </Suspense>
      </section>

      <details className="fold council-block">
        <summary>{c.protocol}</summary>
        <ol className="council-steps">
          {c.steps.map(([name, text], i) => (
            <li key={name}>
              <span className="index latin">{String(i + 1).padStart(2, "0")}</span>
              <p className="council-step-name">{name}</p>
              <p className="council-step-text">{text}</p>
            </li>
          ))}
        </ol>
        <ul className="cr-advisors" aria-label={c.advisorsLabel}>
          {(["strategic", "technical", "critical", "creative"] as const).map((a) => (
            <li key={a}>
              <span className="cr-advisor-name">{c.advisors[a][0]}</span>
              <span className="cr-muted">{c.advisors[a][1]}</span>
            </li>
          ))}
        </ul>
        <p className="field-hint">{c.bounded}</p>
      </details>
    </div>
  );
}

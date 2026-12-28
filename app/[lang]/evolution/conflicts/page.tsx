import { Suspense } from "react";
import { PageHeader } from "@/components/ui/PageHeader";
import { LoadingState } from "@/components/ui/State";
import { ConflictsBody } from "@/components/evolution/ConflictsBody";
import { EvolutionNav } from "@/components/evolution/EvolutionNav";
import { getDictionary, getLocale } from "@/lib/i18n/get-dictionary";
import "@/app/styles/evolution.css";

export async function generateMetadata() {
  return { title: (await getDictionary()).evolution.conflicts.eyebrow };
}

export default async function ConflictsPage() {
  const [t, locale] = await Promise.all([getDictionary(), getLocale()]);
  const E = t.evolution;
  return (
    <div className="page container evx">
      <PageHeader term={t.terms.conflicts} title={E.conflicts.title} />
      <EvolutionNav current="conflicts" locale={locale} E={E} />
      <Suspense fallback={<LoadingState label={E.loading} />}>
        <ConflictsBody locale={locale} t={t} />
      </Suspense>
    </div>
  );
}

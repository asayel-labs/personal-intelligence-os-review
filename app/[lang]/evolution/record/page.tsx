import { Suspense } from "react";
import { PageHeader } from "@/components/ui/PageHeader";
import { LoadingState } from "@/components/ui/State";
import { EvolutionBody } from "@/components/evolution/EvolutionBody";
import { EvolutionNav } from "@/components/evolution/EvolutionNav";
import { getDictionary, getLocale } from "@/lib/i18n/get-dictionary";
import "@/app/styles/evolution.css";

export async function generateMetadata() {
  return { title: (await getDictionary()).evolution.views.record };
}

export default async function EvolutionPage({ searchParams }: PageProps<"/[lang]/evolution/record">) {
  const [t, locale] = await Promise.all([getDictionary(), getLocale()]);
  const E = t.evolution;
  return (
    <div className="page container evx">
      <PageHeader term={t.terms.record} title={E.title} />
      <EvolutionNav current="record" locale={locale} E={E} />
      <Suspense fallback={<LoadingState label={E.loading} />}>
        <EvolutionBody searchParams={searchParams} locale={locale} t={t} />
      </Suspense>
    </div>
  );
}

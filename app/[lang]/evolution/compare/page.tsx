import { Suspense } from "react";
import { PageHeader } from "@/components/ui/PageHeader";
import { LoadingState } from "@/components/ui/State";
import { CompareBody } from "@/components/evolution/CompareBody";
import { EvolutionNav } from "@/components/evolution/EvolutionNav";
import { getDictionary, getLocale } from "@/lib/i18n/get-dictionary";
import "@/app/styles/evolution.css";

export async function generateMetadata() {
  return { title: (await getDictionary()).evolution.compare.eyebrow };
}

export default async function ComparePage({ searchParams }: PageProps<"/[lang]/evolution/compare">) {
  const [t, locale] = await Promise.all([getDictionary(), getLocale()]);
  const E = t.evolution;
  return (
    <div className="page container evx">
      <PageHeader term={t.terms.compare} title={E.compare.title} />
      <EvolutionNav current="compare" locale={locale} E={E} />
      <Suspense fallback={<LoadingState label={E.loading} />}>
        <CompareBody searchParams={searchParams} locale={locale} t={t} />
      </Suspense>
    </div>
  );
}

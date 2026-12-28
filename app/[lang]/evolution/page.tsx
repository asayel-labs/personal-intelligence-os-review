import { Suspense } from "react";
import { HashTarget } from "@/components/ui/HashTarget";
import { PageHeader } from "@/components/ui/PageHeader";
import { LoadingState } from "@/components/ui/State";
import { StoryBody } from "@/components/evolution/StoryBody";
import { EvolutionNav } from "@/components/evolution/EvolutionNav";
import { getDictionary, getLocale } from "@/lib/i18n/get-dictionary";
import "@/app/styles/evolution.css";
import "@/app/styles/evolution-story.css";

export async function generateMetadata() {
  return { title: (await getDictionary()).nav.evolution };
}

/** «تحوّلاتي»: the story of change; the V1 record lives at /evolution/record. */
export default async function EvolutionStoryPage({ searchParams }: PageProps<"/[lang]/evolution">) {
  const [t, locale] = await Promise.all([getDictionary(), getLocale()]);
  const E = t.evolution;
  return (
    <div className="page container evx">
      <HashTarget />
      <PageHeader term={t.terms.evolution} title={E.story.title} />
      <EvolutionNav current="story" locale={locale} E={E} />
      <Suspense fallback={<LoadingState label={E.story.loading} />}>
        <StoryBody searchParams={searchParams} locale={locale} t={t} />
      </Suspense>
    </div>
  );
}

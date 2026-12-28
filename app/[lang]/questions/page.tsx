import { Suspense } from "react";
import { QuestionsBody } from "@/components/gaps/QuestionsBody";
import { PageHeader } from "@/components/ui/PageHeader";
import { LoadingState } from "@/components/ui/State";
import { getDictionary, getLocale } from "@/lib/i18n/get-dictionary";
import "@/app/styles/questions.css";

export async function generateMetadata() {
  return { title: (await getDictionary()).nav.gaps };
}

/** «ما لم أعرفه بعد»: one question at a time, why it matters, and an answer that becomes a proposal. */
export default async function QuestionsPage({ searchParams }: PageProps<"/[lang]/questions">) {
  const [t, locale] = await Promise.all([getDictionary(), getLocale()]);
  return (
    <div className="page container qs">
      <PageHeader term={t.terms.gaps} title={t.gaps.lede} />
      <Suspense fallback={<LoadingState label={t.gaps.loading} />}>
        <QuestionsBody searchParams={searchParams} locale={locale} t={t} />
      </Suspense>
    </div>
  );
}

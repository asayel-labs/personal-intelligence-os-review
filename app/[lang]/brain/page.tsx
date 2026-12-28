import { Suspense } from "react";
import { PageHeader } from "@/components/ui/PageHeader";
import { LoadingState } from "@/components/ui/State";
import { BrainData } from "@/components/brain/BrainData";
import { getDictionary, getLocale } from "@/lib/i18n/get-dictionary";
import "../../styles/brain.css";

export async function generateMetadata() {
  return { title: (await getDictionary()).nav.brain };
}

export default async function BrainPage(props: PageProps<"/[lang]/brain">) {
  const [t, locale] = await Promise.all([getDictionary(), getLocale()]);
  const b = t.brain;
  return (
    <div className="page page-brain container">
      <PageHeader term={t.terms.brain} title={b.title} />
      {/* Session + searchParams are request data: they stream in behind this boundary. */}
      <Suspense fallback={<LoadingState label={b.loading} />}>
        <BrainData searchParams={props.searchParams} locale={locale} labels={b} />
      </Suspense>
    </div>
  );
}

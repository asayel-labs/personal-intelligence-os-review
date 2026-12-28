import { Suspense } from "react";
import { PageHeader } from "@/components/ui/PageHeader";
import { LoadingState } from "@/components/ui/State";
import { DreamContent } from "@/components/dream/DreamContent";
import { getDictionary, getLocale } from "@/lib/i18n/get-dictionary";
import "@/app/styles/inbox.css";
import "../../styles/dream.css";

export async function generateMetadata() {
  return { title: (await getDictionary()).dream.eyebrow };
}

// Server Actions on this page run one Dream step each (≤ 3 sequential judge calls in step 3,
// one reasoning call in step 6), so they get more than the platform default.
export const maxDuration = 300;

export default async function DreamPage({ searchParams }: PageProps<"/[lang]/dream">) {
  const [t, locale] = await Promise.all([getDictionary(), getLocale()]);
  const d = t.dream;
  return (
    <div className="page container dream">
      <PageHeader term={t.terms.dream} title={d.title} />
      <Suspense fallback={<LoadingState label={d.loading} lines={6} />}>
        <DreamContent locale={locale} t={t} searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

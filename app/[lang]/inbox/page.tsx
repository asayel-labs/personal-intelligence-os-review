import { Suspense } from "react";
import { PageHeader } from "@/components/ui/PageHeader";
import { LoadingState } from "@/components/ui/State";
import { InboxContent } from "@/components/inbox/InboxContent";
import { getDictionary, getLocale } from "@/lib/i18n/get-dictionary";

export async function generateMetadata() {
  return { title: (await getDictionary()).nav.inbox };
}

// Server Actions on this page (upload + extraction: ≤ 3 parallel model calls, 90 s timeout each)
// get more than the platform default.
export const maxDuration = 120;

export default async function InboxPage({ searchParams }: PageProps<"/[lang]/inbox">) {
  const [t, locale] = await Promise.all([getDictionary(), getLocale()]);
  const i = t.inbox;
  return (
    <div className="page container">
      <PageHeader term={t.terms.inbox} title={i.title} />
      <Suspense fallback={<LoadingState label={i.loading} />}>
        <InboxContent locale={locale} labels={i} searchParams={searchParams} />
      </Suspense>
    </div>
  );
}

import { Suspense } from "react";
import { StreamsBody } from "@/components/streams/StreamsBody";
import { PageHeader } from "@/components/ui/PageHeader";
import { LoadingState } from "@/components/ui/State";
import { getDictionary, getLocale } from "@/lib/i18n/get-dictionary";
import "@/app/styles/inbox.css";
import "@/app/styles/streams.css";

export const maxDuration = 60;

export async function generateMetadata() {
  return { title: (await getDictionary()).terms.streams.plain };
}

/** «مصادر المعرفة»: what is connected, its state, and what arrived lately. Decisions are made in the Inbox. */
export default async function StreamsPage() {
  const [t, locale] = await Promise.all([getDictionary(), getLocale()]);
  return (
    <div className="page container st">
      <PageHeader term={t.terms.streams} title={t.streams.lede} />
      <Suspense fallback={<LoadingState label={t.streams.loading} />}>
        <StreamsBody locale={locale} t={t} />
      </Suspense>
    </div>
  );
}

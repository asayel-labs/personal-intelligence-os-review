import { Suspense } from "react";
import { AuthorizeBody } from "@/components/external/AuthorizeBody";
import "@/app/styles/streams.css";
import "@/app/styles/external.css";
import { getDictionary, getLocale } from "@/lib/i18n/get-dictionary";

export async function generateMetadata() {
  return { title: (await getDictionary()).external.consent.eyebrow };
}

export default async function AuthorizePage({ searchParams }: PageProps<"/[lang]/authorize">) {
  const [t, locale] = await Promise.all([getDictionary(), getLocale()]);
  return (
    <div className="page container ext-consent">
      <Suspense fallback={<div className="settings-body skeleton" aria-busy="true" />}>
        <AuthorizeBody searchParams={searchParams} labels={t.external} locale={locale} />
      </Suspense>
    </div>
  );
}

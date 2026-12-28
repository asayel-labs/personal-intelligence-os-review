import Link from "next/link";
import { Suspense } from "react";
import { LoadingState } from "@/components/ui/State";
import { MemoryBody } from "@/components/memory/MemoryBody";
import { getDictionary, getLocale } from "@/lib/i18n/get-dictionary";
import "@/app/styles/evolution.css";

export async function generateMetadata() {
  // The title is user data: it is never placed in metadata (which is rendered outside Suspense).
  return { title: (await getDictionary()).memory.eyebrow };
}

export default async function MemoryPage({ params, searchParams }: PageProps<"/[lang]/memories/[id]">) {
  const [t, locale] = await Promise.all([getDictionary(), getLocale()]);
  return (
    <div className="page container">
      <p className="mem-back">
        <Link href={`/${locale}/evolution`} className="mem-link">
          {t.memory.backToEvolution}
        </Link>
      </p>
      <Suspense fallback={<LoadingState label={t.evolution.loading} />}>
        <MemoryBody params={params} searchParams={searchParams} locale={locale} t={t} />
      </Suspense>
    </div>
  );
}

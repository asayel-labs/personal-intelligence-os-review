import { Suspense } from "react";
import { LoadingState } from "@/components/ui/State";
import { SessionView } from "@/components/council/SessionView";
import { getDictionary, getLocale } from "@/lib/i18n/get-dictionary";
import "../../../styles/council.css";

// Server actions on this page run one protocol step each (≤ 4 parallel model calls).
export const maxDuration = 300;
// The shell's Header reads usePathname() outside <Suspense>; with an unknown [id] the pathname is
// request data, so this route may block on navigation instead of failing the prerender.
export const instant = false;

export async function generateMetadata() {
  return { title: (await getDictionary()).nav.council };
}

export default async function CouncilSessionPage({ params, searchParams }: PageProps<"/[lang]/council/[id]">) {
  const [t, locale] = await Promise.all([getDictionary(), getLocale()]);
  return (
    <div className="page container council cr-session">
      <Suspense fallback={<LoadingState label={t.states.loading} lines={8} />}>
        {Promise.all([params, searchParams]).then(([{ id }, sp]) => (
          <SessionView id={id} locale={locale} t={t} autoStart={sp.run === "1"} reused={sp.reused === "1"} />
        ))}
      </Suspense>
    </div>
  );
}

import { Suspense } from "react";
import { LoadingState } from "@/components/ui/State";
import { WelcomeContent } from "@/components/onboarding/WelcomeContent";
import { getDictionary, getLocale } from "@/lib/i18n/get-dictionary";

export async function generateMetadata() {
  return { title: (await getDictionary()).onboarding.metaTitle };
}

// Steps 1 and 3 run the Inbox pipeline from this page (extraction: ≤ 3 parallel model calls,
// 90 s timeout each), like the Inbox page itself.
export const maxDuration = 120;

/** First-run onboarding: guided, resumable, every step skippable. */
export default async function WelcomePage() {
  const [t, locale] = await Promise.all([getDictionary(), getLocale()]);
  return (
    <div className="page container onb">
      {/* Session + onboarding state are request data: they stream in behind this boundary. */}
      <Suspense fallback={<LoadingState label={t.onboarding.loading} />}>
        <WelcomeContent locale={locale} t={t} />
      </Suspense>
    </div>
  );
}

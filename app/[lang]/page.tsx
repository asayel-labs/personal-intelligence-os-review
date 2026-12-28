import { Suspense } from "react";
import Link from "next/link";
import { StartDreamButton } from "@/components/dream/StartDreamButton";
import { HomeQuestion } from "@/components/gaps/HomeQuestion";
import { HomeStreams } from "@/components/streams/HomeStreams";
import { HomeMind } from "@/components/home/HomeMind";
import { TodaySignals } from "@/components/home/TodaySignals";
import { WhenKnowledge } from "@/components/today/WhenKnowledge";
import { Icon } from "@/components/ui/Icon";
import { AskForm } from "@/components/today/AskForm";
import { TodayDate } from "@/components/today/TodayDate";
import { OnboardingBanner } from "@/components/onboarding/OnboardingBanner";
import { getDictionary, getLocale } from "@/lib/i18n/get-dictionary";

export default async function TodayPage() {
  const [t, locale] = await Promise.all([getDictionary(), getLocale()]);
  const d = t.today;
  return (
    <>
      <div className="page container today">
        <header className="today-hero enter">
          <p className="label">
            <TodayDate locale={locale} fallback={d.eyebrow} />
          </p>
          <h1 className="display display-lg">{d.title}</h1>
          <AskForm label={d.askLabel} placeholder={d.askPlaceholder} submit={d.askSubmit} />
        </header>

        {/* The mind as a room, then what changed and what waits — one line each. */}
        <section className="home-mind" aria-label={d.mind.label}>
          <Suspense fallback={<div className="home-brain skeleton" aria-busy="true" />}>
            <HomeMind locale={locale} t={t} />
          </Suspense>
        </section>

        {/* First-run invitation: a calm link to /welcome, never a forced redirect. */}
        <Suspense fallback={null}>
          <OnboardingBanner locale={locale} labels={t.onboarding} />
        </Suspense>

        <Suspense fallback={null}>
          <WhenKnowledge>
            <HomeQuestion locale={locale} t={t} />
          </WhenKnowledge>
        </Suspense>
        <Suspense fallback={null}>
          <HomeStreams />
        </Suspense>
        <Suspense fallback={null}>
          <WhenKnowledge>
            <TodaySignals locale={locale} t={t} />
          </WhenKnowledge>
        </Suspense>
      </div>

      <Suspense fallback={null}>
        <WhenKnowledge>
          <section className="paper today-dream" aria-labelledby="dream-title">
            <div className="container today-dream-inner">
              <div>
                <p className="label">{d.dream.label}</p>
                <h2 id="dream-title" className="display display-md">
                  {d.dream.title}
                </h2>
              </div>
              <div className="today-dream-body">
                <p className="lede">{d.dream.text}</p>
                <div className="today-dream-action">
                  <StartDreamButton
                    locale={locale}
                    labels={{ start: d.dream.action, starting: t.dream.starting, errors: t.dream.errors }}
                  />
                  <Link href={`/${locale}/dream`} className="btn btn-quiet">
                    {d.dream.open}
                    <Icon name="arrow" flip />
                  </Link>
                </div>
              </div>
            </div>
          </section>
        </WhenKnowledge>
      </Suspense>
    </>
  );
}

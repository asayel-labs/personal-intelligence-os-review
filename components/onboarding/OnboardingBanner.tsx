import { LinkButton } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { fmt } from "@/components/inbox/format";
import type { Locale } from "@/lib/i18n/config";
import { context } from "@/lib/memory/service";
import { hasMemories, loadOnboarding } from "@/lib/onboarding/service";
import { shouldInvite } from "@/lib/onboarding/state";
import type { OnboardingLabels } from "./types";
import "@/app/styles/onboarding.css";

/**
 * First-run invitation on Today: a calm banner (not a redirect) while onboarding is unfinished and
 * the account has no memories yet, or onboarding was started and not finished (resume). Renders
 * nothing otherwise, and nothing if the state cannot be read (Today must never fail because of it).
 */
export async function OnboardingBanner({ locale, labels: O }: { locale: Locale; labels: OnboardingLabels }) {
  const ctx = await context();
  let invite: boolean;
  let resume: boolean;
  let stepName: string;
  try {
    const [{ state }, any] = await Promise.all([loadOnboarding(ctx), hasMemories(ctx)]);
    invite = shouldInvite(state, any ? 1 : 0);
    resume = state.started_at !== null;
    stepName = O.steps[state.step];
  } catch {
    return null;
  }
  if (!invite) return null;
  const B = O.banner;
  return (
    <aside className="onb-banner enter" aria-labelledby="onb-banner-title">
      <p className="label">
        <span className="index latin" aria-hidden="true">
          00
        </span>{" "}
        {B.label}
      </p>
      <h2 id="onb-banner-title" className="display display-sm">
        {resume ? B.resumeTitle : B.title}
      </h2>
      <p className="onb-banner-text">{resume ? fmt(B.resumeText, { step: stepName }, locale) : B.text}</p>
      <LinkButton id="onb-banner-link" href={`/${locale}/welcome`} variant="solid">
        {resume ? B.resume : B.start}
        <Icon name="arrow" flip />
      </LinkButton>
    </aside>
  );
}

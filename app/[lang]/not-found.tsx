import { LinkButton } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/State";
import { getDictionary, getLocale } from "@/lib/i18n/get-dictionary";

export default async function NotFound() {
  const [t, locale] = await Promise.all([getDictionary(), getLocale()]);
  return (
    <div className="page container">
      <EmptyState
        titleAs="h1"
        title={t.states.notFoundTitle}
        text={t.states.notFoundText}
        action={
          <LinkButton href={`/${locale}`} variant="line">
            {t.states.back}
          </LinkButton>
        }
      />
    </div>
  );
}

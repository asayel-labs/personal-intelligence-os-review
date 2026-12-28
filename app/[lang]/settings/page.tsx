import Link from "next/link";
import { Suspense, type ReactNode } from "react";
import { AccountSection } from "@/components/settings/AccountSection";
import { IntegrationsSection } from "@/components/settings/IntegrationsSection";
import { UsageSection } from "@/components/settings/UsageSection";
import { MaintenanceSection } from "@/components/settings/MaintenanceSection";
import { PrivacySection } from "@/components/settings/PrivacySection";
import { HashTarget } from "@/components/ui/HashTarget";
import { PageHeader } from "@/components/ui/PageHeader";
import { SectionHead } from "@/components/ui/State";
import "@/app/styles/streams.css";
import "@/app/styles/external.css";
import { getDictionary, getLocale } from "@/lib/i18n/get-dictionary";

export async function generateMetadata() {
  return { title: (await getDictionary()).nav.settings };
}

// Connecting an account and reading it for the first time run from here.
export const maxDuration = 60;

const FONTS = ["IBM Plex Sans Arabic", "Noto Naskh Arabic", "Instrument Serif", "Archivo", "IBM Plex Mono"];

/** One settings area: its name and one line on what it is for; its details open inside it. */
function SettingsRow({ id, index, title, text, children }: { id: string; index: string; title: string; text: string; children: ReactNode }) {
  return (
    <section className="settings-row" aria-labelledby={id}>
      <div className="settings-head">
        <SectionHead id={id} index={index} label={title} />
        <p className="muted">{text}</p>
      </div>
      {children}
    </section>
  );
}

export default async function SettingsPage({ searchParams }: PageProps<"/[lang]/settings">) {
  const [t, locale] = await Promise.all([getDictionary(), getLocale()]);
  const s = t.settings;
  return (
    <div className="page container settings">
      <HashTarget />
      <PageHeader term={t.terms.settings} title={s.title} />

      <SettingsRow id="set-account" index="01" title={t.auth.account} text={s.sections.account}>
        <Suspense fallback={<div className="settings-body skeleton" aria-busy="true" />}>
          <AccountSection
            labels={{
              signedInAs: t.auth.signedInAs,
              signOut: t.auth.signOut,
              displayName: s.displayName,
              save: s.save,
              saved: s.saved,
              error: s.saveError,
            }}
          />
        </Suspense>
      </SettingsRow>

      <SettingsRow id="set-connections" index="02" title={s.integrations.title} text={s.sections.connections}>
        <Suspense fallback={<div className="settings-body skeleton" aria-busy="true" />}>
          <IntegrationsSection t={t} locale={locale} searchParams={searchParams} />
        </Suspense>
      </SettingsRow>

      <SettingsRow id="set-usage" index="03" title={s.usage} text={s.sections.usage}>
        <Suspense fallback={<div className="settings-body skeleton" aria-busy="true" />}>
          <UsageSection locale={locale} labels={s.usageLabels} />
        </Suspense>
      </SettingsRow>

      <SettingsRow id="set-maint" index="04" title={s.maintenance} text={s.sections.maintenance}>
        <Suspense fallback={<div className="settings-body skeleton" aria-busy="true" />}>
          <MaintenanceSection labels={s.maintenanceLabels} />
        </Suspense>
      </SettingsRow>

      <SettingsRow id="set-privacy" index="05" title={s.privacy} text={s.sections.privacy}>
        <Suspense fallback={<div className="settings-body skeleton" aria-busy="true" />}>
          <PrivacySection
            locale={locale}
            labels={{
              exportTitle: s.exportTitle,
              retentionTitle: s.retentionTitle,
              dangerTitle: s.dangerTitle,
              exportText: s.exportText,
              export: s.export,
              exportObsidian: s.exportObsidian,
              reauth: s.reauth,
              deleteTitle: s.deleteTitle,
              delete: s.delete,
              deleteText: s.deleteText,
              deleteConfirmLabel: s.deleteConfirmLabel,
              deleteConfirmHint: s.deleteConfirmHint,
              deleting: s.deleting,
              deleteDemo: s.deleteDemo,
              deleteErrors: s.deleteErrors,
              retention: s.retention,
            }}
          />
        </Suspense>
      </SettingsRow>

      <details className="fold settings-about" id="set-about">
        <summary>{s.about}</summary>
        <div className="settings-body">
          <p>{s.aboutText}</p>
          <Link href={`/${locale}/system`} className="btn btn-quiet">
            {s.system}
          </Link>
          <details className="fold">
            <summary>{s.fonts}</summary>
            <p>{s.fontsText}</p>
            <ul className="settings-fonts latin">
              {FONTS.map((f) => (
                <li key={f}>
                  <span>{f}</span>
                  <span className="label">OFL 1.1</span>
                </li>
              ))}
            </ul>
          </details>
        </div>
      </details>
    </div>
  );
}

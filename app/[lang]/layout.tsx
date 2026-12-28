import type { Metadata, Viewport } from "next";
import { Suspense } from "react";
import { fontVariables } from "../fonts";
import { Header } from "@/components/shell/Header";
import { AssistantDrawer } from "@/components/shell/AssistantDrawer";
import { DemoNotice } from "@/components/shell/DemoNotice";
import { activeLocales, dirOf } from "@/lib/i18n/config";
import { getDictionary, getLocale } from "@/lib/i18n/get-dictionary";
import "../styles/tokens.css";
import "../styles/base.css";
import "../styles/ui.css";
import "../styles/shell.css";
import "../styles/pages.css";
import "../styles/evidence.css";
import "../styles/mark.css";

// Shell pages hold no user data, so prerendering one copy per locale is safe.
export async function generateStaticParams() {
  return activeLocales.map((lang) => ({ lang }));
}

export async function generateMetadata(): Promise<Metadata> {
  const t = await getDictionary();
  return { title: { default: t.meta.title, template: `%s · ${t.meta.title}` }, description: t.meta.description };
}

export const viewport: Viewport = { themeColor: "#05070A", colorScheme: "dark" };

export default async function RootLayout({ children }: LayoutProps<"/[lang]">) {
  const locale = await getLocale();
  const t = await getDictionary();
  return (
    <html lang={locale} dir={dirOf(locale)} className={fontVariables}>
      <body>
        <a href="#content" className="skip-link">
          {t.shell.skip}
        </a>
        {/* Header reads usePathname(): under a dynamic segment with no generateStaticParams
            (e.g. /memories/[id]) the pathname is request-time data and needs a boundary. Static
            routes still prerender the full header; the header is fixed, so the empty fallback
            causes no layout shift. */}
        <Suspense fallback={null}>
          <Header
            locale={locale}
            labels={{ nav: t.nav, menu: t.shell.menu, close: t.shell.close, ask: t.shell.ask }}
          />
        </Suspense>
        <main id="content" tabIndex={-1}>
          {children}
        </main>
        <Suspense fallback={null}>
          <DemoNotice label={t.shell.demo} leave={t.shell.demoLeave} />
        </Suspense>
        <Suspense fallback={null}>
          <AssistantDrawer locale={locale} labels={{ ...t.assistant, close: t.shell.close, evidence: t.evidence, kinds: { ...t.evolution.kind, source: t.assistant.kindSource } }} />
        </Suspense>
      </body>
    </html>
  );
}

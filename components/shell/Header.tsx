"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { Drawer } from "@/components/ui/Drawer";
import { IconButton } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { isAuthRoute, navItems, openAssistant, type NavKey } from "@/lib/nav";
import type { Locale } from "@/lib/i18n/config";

export type HeaderLabels = {
  nav: Record<NavKey, string> & { primary: string };
  menu: string;
  close: string;
  ask: string;
};

function isActive(pathname: string, href: string, locale: Locale) {
  return href === `/${locale}` ? pathname === href : pathname.startsWith(href);
}

export function Header({ locale, labels }: { locale: Locale; labels: HeaderLabels }) {
  const pathname = usePathname();
  const [scrolled, setScrolled] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  // Close the mobile drawer whenever the route changes.
  const [lastPath, setLastPath] = useState(pathname);
  if (pathname !== lastPath) {
    setLastPath(pathname);
    setMenuOpen(false);
  }

  if (isAuthRoute(pathname)) {
    return (
      <header className="nav-hd" data-scrolled={scrolled ? "1" : "0"}>
        <div className="nav-row">
          <Link href={`/${locale}`} className="wordmark latin">
            <span className="wordmark-dot" aria-hidden="true" />
            Personal Intelligence <em>OS</em>
          </Link>
        </div>
      </header>
    );
  }

  const links = navItems.map((item, i) => {
    const href = `/${locale}${item.path}`;
    return { ...item, href, index: String(i + 1).padStart(2, "0"), active: isActive(pathname, href, locale) };
  });

  return (
    <header className="nav-hd" data-scrolled={scrolled ? "1" : "0"}>
      <div className="nav-row">
        <Link href={`/${locale}`} className="wordmark latin" aria-label={`Personal Intelligence OS — ${labels.nav.today}`}>
          <span className="wordmark-dot" aria-hidden="true" />
          Personal Intelligence <em>OS</em>
        </Link>

        <nav aria-label={labels.nav.primary} className="nav-links">
          {links.map((l) => (
            <Link key={l.key} href={l.href} className="nav-link" aria-current={l.active ? "page" : undefined}>
              {labels.nav[l.key]}
              <span className="nav-ul" aria-hidden="true" />
            </Link>
          ))}
        </nav>

        <div className="nav-actions">
          <button type="button" className="btn btn-line nav-ask" onClick={() => openAssistant()}>
            <Icon name="ask" />
            <span>{labels.ask}</span>
            <kbd className="nav-kbd latin" aria-hidden="true">
              ⌘K
            </kbd>
          </button>
          <IconButton
            icon="menu"
            label={labels.menu}
            className="nav-burger"
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen(true)}
          />
        </div>
      </div>

      <Drawer
        open={menuOpen}
        onClose={() => setMenuOpen(false)}
        title={labels.nav.primary}
        closeLabel={labels.close}
        side="start"
      >
        <nav aria-label={labels.nav.primary} className="drawer-nav">
          {links.map((l) => (
            <Link key={l.key} href={l.href} className="drawer-link" aria-current={l.active ? "page" : undefined}>
              <span className="index latin" aria-hidden="true">
                {l.index}
              </span>
              {labels.nav[l.key]}
            </Link>
          ))}
        </nav>
      </Drawer>
    </header>
  );
}

import { LinkButton } from "@/components/ui/Button";
import { EmptyState } from "@/components/ui/State";
import { Icon } from "@/components/ui/Icon";
import { currentKnowledge } from "@/components/today/knowledge";
import { context, linksAt } from "@/lib/memory/service";
import { REGIONS, regionOf } from "@/lib/graph/regions";
import type { Locale } from "@/lib/i18n/config";
import type { Dictionary } from "@/lib/i18n/get-dictionary";
import { HomeWalk, type HomeRegion } from "./HomeWalk";

/**
 * What this mind holds now, as a place: the account's current knowledge and links
 * (read through RLS, nothing generated) become the room the person walks into; each region's name
 * leads to its latest knowledge in the Living Brain. An empty account sees an honest empty state, never sample content.
 */
export async function HomeMind({ locale, t }: { locale: Locale; t: Dictionary }) {
  const m = t.today.mind;
  const knowledge = await currentKnowledge();
  if (knowledge.length === 0) {
    return (
      <EmptyState
        title={m.emptyTitle}
        text={m.emptyText}
        action={
          <LinkButton href={`/${locale}/inbox`} variant="quiet">
            {m.emptyAction}
            <Icon name="arrow" flip />
          </LinkButton>
        }
      />
    );
  }
  const regions: HomeRegion[] = REGIONS.map((r) => {
    const rows = knowledge.filter((k) => regionOf(k.kind) === r.id);
    const latest = rows.reduce<(typeof rows)[number] | null>((best, k) => (!best || Date.parse(k.sys_from) > Date.parse(best.sys_from) ? k : best), null);
    return { id: r.id, name: m.regions[r.id], count: rows.length, latest: latest ? { id: latest.memory_id, title: latest.title } : null };
  });
  // Only links whose two ends are current knowledge become threads (the layout drops the rest).
  const links = await linksAt(await context());
  // Request-time server component: "recent" is measured from this request's clock.
  // eslint-disable-next-line react-hooks/purity
  const nowMs = Date.now();
  return (
    <HomeWalk
      items={knowledge.map((k) => ({ id: k.memory_id, kind: k.kind, title: k.title, recordedAt: k.sys_from }))}
      links={links.map((l) => ({ from: l.from_memory_id, to: l.to_memory_id }))}
      regions={regions}
      nowMs={nowMs}
      locale={locale}
      labels={{ scene: m.scene, latest: m.latest, empty: m.none, skip: m.skip, pause: m.pause, play: m.play, open: m.open, inBrain: m.inBrain, close: m.close }}
    />
  );
}

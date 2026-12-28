import Link from "next/link";
import { ConflictLabel } from "@/components/evolution/parts";
import { context } from "@/lib/memory/service";
import { conflictGroup } from "@/lib/memory/conflict-judge";
import { todayData } from "@/lib/memory/today";
import { dateLocale, type Locale } from "@/lib/i18n/config";
import type { Dictionary } from "@/lib/i18n/get-dictionary";

/**
 * Brief signals: what changed and what is waiting, one line each, from real data only.
 * Each line leads to the screen that owns it; nothing here is generated or estimated. A calm day
 * says so in one line. The longer lists live on their screens (evolution, conflicts, inbox, dream).
 */
export async function TodaySignals({ locale, t }: { locale: Locale; t: Dictionary }) {
  const d = t.today;
  const S = d.signals;
  const { feed, conflicts, conflictCounts, titles, batches, stale } = await todayData(await context());
  const fmt = new Intl.DateTimeFormat(dateLocale[locale], { day: "numeric", month: "long", timeZone: "UTC" });
  const pending = batches.reduce((n, [, c]) => n + c, 0);
  const firstBatch = batches.find(([id]) => id)?.[0];
  const latest = feed[0];
  // A contradiction is shown before a tension, a tension before an overlap; each line counts only its own group.
  const conflict =
    conflicts.find((c) => conflictGroup(c.relation, c.kind) === "contradiction") ??
    conflicts.find((c) => conflictGroup(c.relation, c.kind) === "tension") ??
    conflicts[0];
  const group = conflict ? conflictGroup(conflict.relation, conflict.kind) : null;
  const G = t.evolution.conflicts.groups;

  if (!latest && !conflict && !pending && !stale.length) return <p className="home-signals-quiet">{S.quiet}</p>;

  return (
    <ul className="home-signals" aria-label={S.label}>
      {latest && (
        <li>
          <span className="label">{S.latest}</span>
          <span className="home-signal-body">
            <Link href={`/${locale}/memories/${latest.memory_id}`} dir="auto">
              {latest.title ?? "—"}
            </Link>{" "}
            <span className="home-signal-meta">
              {d.changeTypes[latest.change_type as keyof typeof d.changeTypes] ?? latest.change_type} · {fmt.format(new Date(latest.sys_from))}
            </span>
            {latest.change_reason && (
              <span className="home-signal-why" dir="auto">
                {latest.change_reason}
              </span>
            )}
          </span>
          <Link href={`/${locale}/evolution/record`} className="home-signal-go">
            {S.toEvolution}
          </Link>
        </li>
      )}
      {conflict && (
        <li>
          <span className="label">
            {group && G[group]} <bdi className="latin">{group ? conflictCounts[group] : 0}</bdi>
          </span>
          <span className="home-signal-body">
            <ConflictLabel relation={conflict.relation} kind={conflict.kind} E={t.evolution} />{" "}
            <bdi>{titles.get(conflict.version_a)?.title ?? "—"}</bdi> ⟷ <bdi>{titles.get(conflict.version_b)?.title ?? "—"}</bdi>
            {group !== "overlap" && conflictCounts.overlap > 0 && (
              <span className="home-signal-meta">
                {" "}
                · {G.overlap} <bdi className="latin">{conflictCounts.overlap}</bdi>
              </span>
            )}
          </span>
          <Link href={`/${locale}/evolution/conflicts`} className="home-signal-go">
            {d.conflicts.action}
          </Link>
        </li>
      )}
      {pending > 0 && (
        <li>
          <span className="label">
            {S.review} <bdi className="latin">{pending}</bdi>
          </span>
          <span className="home-signal-body">{S.reviewText}</span>
          <Link href={`/${locale}/inbox${firstBatch ? `?batch=${firstBatch}` : ""}`} className="home-signal-go">
            {d.openBatch}
          </Link>
        </li>
      )}
      {stale.length > 0 && (
        <li>
          <span className="label">
            {S.stale} <bdi className="latin">{stale.length}</bdi>
          </span>
          <details className="home-signal-body">
            <summary dir="auto">{stale[0].title ?? "—"}</summary>
            <ul>
              {stale.map((s) => (
                <li key={s.memory_id}>
                  <Link href={`/${locale}/memories/${s.memory_id}`} dir="auto">
                    {s.title ?? "—"}
                  </Link>{" "}
                  <span className="home-signal-meta">{fmt.format(new Date(s.sys_from))}</span>
                </li>
              ))}
            </ul>
          </details>
        </li>
      )}
    </ul>
  );
}

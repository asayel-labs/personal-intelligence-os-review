import Link from "next/link";
import { EmptyState } from "@/components/ui/State";
import { context } from "@/lib/memory/service";
import { listSessions } from "@/lib/council/service";
import { dateLocale, type Locale } from "@/lib/i18n/config";
import type { Dictionary } from "@/lib/i18n/get-dictionary";

/** Decision log: every session, newest first; decided ones link to their decision memory. */
export async function DecisionLog({ locale, t }: { locale: Locale; t: Dictionary }) {
  const c = t.council;
  const sessions = await listSessions(await context());
  if (sessions.length === 0) return <EmptyState title={c.logEmpty} />;
  const fmt = new Intl.DateTimeFormat(dateLocale[locale], { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
  return (
    <ol className="cr-log">
      {sessions.map((s, i) => (
        <li key={s.id} data-status={s.status}>
          <span className="index latin" aria-hidden="true">
            {String(sessions.length - i).padStart(2, "0")}
          </span>
          <div className="cr-log-body">
            <Link href={`/${locale}/council/${s.id}`} className="cr-log-q" dir="auto">
              {s.question}
            </Link>
            <p className="cr-log-meta">
              <span className="label">{c.status[s.status]}</span>
              <span> · <bdi>{fmt.format(new Date(s.decided_at ?? s.created_at))}</bdi></span>
            </p>
            {s.status === "decided" &&
              (s.decision ? (
                <Link href={`/${locale}/memories/${s.decision.memoryId}`} className="cr-log-decision" dir="auto">
                  {s.decision.title ?? c.decision.openMemory}
                </Link>
              ) : (
                <p className="cr-muted">{c.notRecorded}</p>
              ))}
          </div>
        </li>
      ))}
    </ol>
  );
}

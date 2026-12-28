import Link from "next/link";
import { fmt, fmtDay } from "@/components/inbox/format";
import { BrainMark } from "@/components/world/BrainMark";
import { ErrorState } from "@/components/ui/State";
import { overview, type Overview } from "@/lib/connectors/service";
import { externalAccess } from "@/lib/external/service";
import { cleanTitle } from "@/lib/text/brief";
import { context } from "@/lib/memory/service";
import { dateLocale, type Locale } from "@/lib/i18n/config";
import type { Dictionary } from "@/lib/i18n/get-dictionary";
import { AutoSync } from "./AutoSync";
import { StreamsDesk, type ToolRow } from "./StreamsDesk";

/** The two assistants, by the host their identity comes from. */
const ASSISTANTS = [{ name: "Claude", host: "claude.ai" }, { name: "ChatGPT", host: "chatgpt.com" }];
const ARRIVED = 5;

export async function StreamsBody({ locale, t }: { locale: Locale; t: Dictionary }) {
  const ctx = await context();
  const S = t.streams;
  let data: Overview;
  try {
    data = await overview(ctx);
  } catch {
    return <ErrorState title={S.loadError} />;
  }
  const outside = await externalAccess(ctx).catch(() => null);
  const live = (outside?.apps ?? []).filter((a) => !a.ended);
  const stamp = (iso: string) => new Intl.DateTimeFormat(dateLocale[locale], { dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));
  const connected = live.map((a): ToolRow => {
    const { accepted = 0, pending = 0 } = data.tools[a.name] ?? {};
    const sent = a.reads.find((r) => r.tool === "propose" && r.outcome === "ok");
    return {
      key: a.id, name: a.name, accepted, state: pending ? "waiting" : "active",
      status: pending ? `${t.external.connected} · ${fmt(S.waiting, { n: pending }, locale)}` : t.external.connected,
      line: sent ? `${t.external.lastSent} ${stamp(sent.at)}` : a.lastUsed ? `${t.external.lastUsed} ${stamp(a.lastUsed)}` : t.external.neverUsed,
    };
  });
  // Unreadable is not "not connected": then the assistants are simply not listed.
  const missing = outside ? ASSISTANTS.filter((k) => !live.some((a) => a.host === k.host)).map((k): ToolRow => ({ key: k.host, name: k.name, accepted: 0, state: "off", status: t.external.notConnected, line: "" })) : [];
  const waiting = Object.values(data.tools).reduce((n, x) => n + x.pending, 0) + data.streams.reduce((n, x) => n + x.pending, 0);
  return (
    <div className="st-body">
      {data.simulated && <p className="st-sim label" role="note">{S.simulated}</p>}
      <StreamsDesk data={data} opened={null} labels={S} locale={locale} tools={[...connected, ...missing]} mark={<BrainMark className="st-brain" />} />
      {!outside && <p className="field-error" role="alert">{t.external.loadError}</p>}
      {waiting > 0 && (
        <p className="st-waiting">
          <span>{fmt(S.waiting, { n: waiting }, locale)}</span> <Link className="btn btn-line" href={`/${locale}/inbox#review`}>{S.toInbox}</Link>
        </p>
      )}
      {data.arrivals.length > 0 && (
        <section aria-labelledby="st-arrivals-h">
          <h2 id="st-arrivals-h" className="display display-sm">{S.arrivals.title}</h2>
          <ul className="st-log">
            {data.arrivals.slice(0, ARRIVED).map((a) => (
              <li key={a.id}>
                <span className="label"><time dateTime={a.at} suppressHydrationWarning>{fmtDay(a.at, locale)}</time> · {S.arrivals[a.how]}</span>
                <span><Link className="mem-link" href={`/${locale}/memories/${a.memoryId}`}>{cleanTitle(a.title, locale)}</Link></span>
                <span className="field-hint"><bdi>{a.from}</bdi></span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <Link className="btn btn-line st-manage" href={`/${locale}/settings#set-connections`}>{S.toSettings}</Link>
      <AutoSync ids={data.streams.filter((s) => s.due).map((s) => s.id)} sent={data.sent} />
    </div>
  );
}

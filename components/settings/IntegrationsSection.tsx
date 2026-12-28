import Link from "next/link";
import { headers } from "next/headers";
import { z } from "zod";
import { ExternalControls } from "@/components/external/ExternalControls";
import { AutoSync } from "@/components/streams/AutoSync";
import { StreamsDesk } from "@/components/streams/StreamsDesk";
import { overview } from "@/lib/connectors/service";
import { isLocal, resourceOf, serverOrigin } from "@/lib/external/oauth";
import { externalAccess } from "@/lib/external/service";
import { context } from "@/lib/memory/service";
import type { Locale } from "@/lib/i18n/config";
import type { Dictionary } from "@/lib/i18n/get-dictionary";

const one = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);

/** «الربط والتكاملات»: the one place where accounts and assistants are connected, limited and ended. */
export async function IntegrationsSection({ t, locale, searchParams }: { t: Dictionary; locale: Locale; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const S = t.streams;
  const I = t.settings.integrations;
  const [ctx, sp, h] = await Promise.all([context(), searchParams, headers()]);
  const [data, tools] = await Promise.all([overview(ctx).catch(() => null), externalAccess(ctx).catch(() => null)]);
  const origin = serverOrigin(h.get("host"));
  const problem = one(sp.problem);
  // Deferred by the owner: a source that this deployment cannot connect is not offered. Nothing of it is removed.
  const sources = data && (data.streams.length > 0 || data.providers.some((p) => p.available));
  const opened = z.string().uuid().safeParse(one(sp.stream));
  return (
    <div className="settings-body settings-wide">
      {problem && problem in S.problems && <p className="st-problem" role="alert">{S.problems[problem as keyof typeof S.problems]}</p>}
      {(sources || !data) && <h3 className="label">{I.sources}</h3>}
      {!data && <p className="field-error" role="alert">{S.loadError}</p>}
      {data?.simulated && <p className="st-sim label" role="note">{S.simulated}</p>}
      {/* Sign-ins return here: files picked in Drive are read at once, without another press. */}
      {data && <AutoSync ids={data.streams.filter((s) => s.due).map((s) => s.id)} sent={data.sent} />}
      {data && sources && <StreamsDesk data={data} opened={opened.success ? opened.data : null} labels={S} locale={locale} />}
      <h3 className="label" id="set-external">{I.tools}</h3>
      {tools
        ? <ExternalControls data={tools} address={origin && resourceOf(origin)} local={origin !== null && isLocal(origin)} labels={t.external} kinds={t.inbox.kinds} locale={locale} />
        : <p className="field-error" role="alert">{t.external.loadError}</p>}
      <details className="fold">
        <summary>{I.past}</summary>
        <p>{I.pastText}</p>
        <Link className="btn btn-line" href={`/${locale}/inbox`}>{I.toImport}</Link>
      </details>
      <Link className="btn btn-quiet" href={`/${locale}/sources`}>{I.toStreams}</Link>
    </div>
  );
}

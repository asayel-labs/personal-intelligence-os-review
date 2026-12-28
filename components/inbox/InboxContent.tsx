import Link from "next/link";
import { redirect } from "next/navigation";
import { z } from "zod";
import { ErrorState, SectionHead } from "@/components/ui/State";
import { llmConfigured } from "@/lib/ai/llm";
import { AutoSync } from "@/components/streams/AutoSync";
import { overview, received } from "@/lib/connectors/service";
import { getDictionary } from "@/lib/i18n/get-dictionary";
import { getBatch, listSources, type SourceSummary } from "@/lib/ingest/queries";
import { context } from "@/lib/memory/service";
import type { Locale } from "@/lib/i18n/config";
import { Arrivals } from "./Arrivals";
import { BatchReview } from "./BatchReview";
import { ChatGptImport } from "./ChatGptImport";
import { KnowledgePackImport } from "./KnowledgePackImport";
import { AddSource } from "./AddSource";
import { IntakePanel } from "./IntakePanel";
import { SourceList } from "./SourceList";
import { PendingReview } from "./PendingReview";
import { fmt, type InboxLabels } from "./format";
import "@/app/styles/inbox.css";
import "@/app/styles/streams.css";

const batchParam = z.string().uuid();
const PENDING_INLINE = 3;
const ARRIVED_INLINE = 5;

/**
 * Per-user Inbox content. Reads the session and the URL, so it renders at request time inside the
 * page's <Suspense> boundary (Cache Components). `?batch=<id>` shows one batch for review.
 */
export async function InboxContent({
  locale,
  labels: L,
  searchParams,
}: {
  locale: Locale;
  labels: InboxLabels;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const ctx = await context();
  const sp = await searchParams;
  const requested = batchParam.safeParse(sp.batch);

  if (requested.success) {
    const batch = await getBatch(ctx, requested.data);
    if (!batch) {
      return (
        <ErrorState
          title={L.review.notFound}
          action={
            <Link href={`/${locale}/inbox`} className="btn btn-line">
              {L.review.back}
            </Link>
          }
        />
      );
    }
    // Dream batches are reviewed on the Dream screen (merge proposals, no source).
    if (batch.origin === "blind_spot") redirect(`/${locale}/questions`); // an answer is reviewed beside its question
    if (batch.origin === "connector") redirect(`/${locale}/inbox#review`); // decided item by item
    if (batch.origin === "dream") redirect(`/${locale}/dream?batch=${batch.id}`);
    return <BatchReview batch={batch} locale={locale} labels={L} />;
  }

  let sources: SourceSummary[];
  try {
    sources = await listSources(ctx);
  } catch {
    return <ErrorState title={L.loadError} />;
  }
  const ai = llmConfigured(ctx.user.id);
  const pending = sources.filter((s) => s.batchId && s.pending > 0);
  // Proposals first: the newest few batches are reviewed right here; older ones stay one link away.
  const inline = (await Promise.all(pending.slice(0, PENDING_INLINE).map((s) => getBatch(ctx, s.batchId!)))).filter((b) => b !== null);
  const later = pending.slice(PENDING_INLINE);
  // What Claude, ChatGPT and connected accounts suggested is decided here, and only here.
  const [arrived, log, t] = await Promise.all([overview(ctx).catch(() => null), received(ctx).catch(() => []), getDictionary()]);
  const outside = (await Promise.all((arrived?.batches ?? []).slice(0, ARRIVED_INLINE).map((id) => getBatch(ctx, id)))).filter((b) => b !== null);

  return (
    <div className="ibx">
      <AutoSync ids={[]} sent={arrived?.sent ?? false} />
      {!arrived && <p className="field-error" role="alert">{t.streams.loadError}</p>}
      {arrived && <Arrivals batches={outside} more={arrived.batches.length - outside.length} log={log} labels={L} locale={locale} />}
      {inline.length > 0 && <PendingReview batches={inline} locale={locale} labels={L} />}
      {later.length > 0 && (
        <section className="ibx-pending" aria-labelledby="ibx-pending-h">
          <SectionHead id="ibx-pending-h" label={L.pending.more} />
          <ul className="ibx-pending-list">
            {later.map((s) => (
              <li key={s.id}>
                <Link href={`/${locale}/inbox?batch=${s.batchId}`} className="ibx-pending-link">
                  <bdi className="ibx-pending-title">{s.title}</bdi>
                  <span className="label">{fmt(L.pending.count, { n: s.pending }, locale)}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      {/* Every way in, behind one action: paste or upload, a knowledge pack, a ChatGPT export. */}
      <AddSource label={L.add.label} startOpen={pending.length === 0 && sources.length === 0 && outside.length === 0}>
        {!ai && (
          <p className="ibx-ai-note" role="note">
            {L.ai.unavailable}{" "}
            <Link href={`/${locale}/memories/new`} className="ibx-inline-link">
              {L.ai.createManually}
            </Link>
          </p>
        )}
        <IntakePanel locale={locale} labels={L} ai={ai} index="" />
        <KnowledgePackImport locale={locale} labels={L} />
        <ChatGptImport locale={locale} labels={L} userId={ctx.user.id} />
      </AddSource>

      <SourceList sources={sources} locale={locale} labels={L} ai={ai} index="" />
    </div>
  );
}

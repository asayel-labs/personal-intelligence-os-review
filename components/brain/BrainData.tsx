import Form from "next/form";
import Link from "next/link";
import { z } from "zod";
import { Button, LinkButton } from "@/components/ui/Button";
import { EmptyState, ErrorState } from "@/components/ui/State";
import { DateField } from "@/components/ui/DateField";
import { buildGraph } from "@/lib/graph/model";
import { dateLocale, type Locale } from "@/lib/i18n/config";
import type { DictionaryShape } from "@/lib/i18n/dictionaries/ar";
import { parseTimeTravel, type TimeTravel } from "@/lib/memory/asof";
import { MemoryError } from "@/lib/memory/errors";
import * as memory from "@/lib/memory/service";
import { cleanTitle } from "@/lib/text/brief";
import { BrainView } from "./BrainView";
import type { BrainNode } from "./types";

type Labels = DictionaryShape["brain"];
type Search = Record<string, string | string[] | undefined>;

const nodeParam = z.string().uuid();

/**
 * Server half of the Living Brain: reads the session and the URL (?mode=&at=&node=), loads the
 * memories and links visible at that as-of point (filtered in SQL), lays the graph out once on the
 * server and hands a compact model to the client view.
 */
export async function BrainData({ searchParams, locale, labels: L }: { searchParams: Promise<Search>; locale: Locale; labels: Labels }) {
  const sp = await searchParams;
  const tt = parseTimeTravel({ mode: sp.mode, at: sp.at });
  const ctx = await memory.context(); // redirects to sign-in without a verified session

  let knowledge: Awaited<ReturnType<typeof memory.knowledgeAt>>;
  let links: Awaited<ReturnType<typeof memory.linksAt>>;
  let privateIds: Set<string>;
  try {
    [knowledge, links, privateIds] = await Promise.all([memory.knowledgeAt(ctx, tt.asOf), memory.linksAt(ctx, tt.asOf), memory.privateMemoryIds(ctx)]);
  } catch (e) {
    if (e instanceof MemoryError) return <ErrorState title={L.loadError} />;
    throw e;
  }

  const fmt = new Intl.DateTimeFormat(dateLocale[locale], { dateStyle: "medium", timeZone: "UTC" });
  const day = (iso: string) => fmt.format(new Date(iso));
  // Region-anchored layout: each kind of knowledge settles in its lobe of the outline.
  const model = buildGraph(knowledge, links, { regions: true, layout: { width: 1200, height: 760 } });
  const nodes: BrainNode[] = model.nodes.map((n) => ({
    ...n,
    title: cleanTitle(n.title, locale),
    ...(cleanTitle(n.title, locale) !== n.title ? { recordedTitle: n.title } : {}),
    validFromLabel: day(n.validFrom),
    validToLabel: n.validTo ? day(n.validTo) : null,
    recordedLabel: day(n.recordedAt),
    private: privateIds.has(n.id),
  }));
  const dateLabel = tt.at ? day(`${tt.at}T00:00:00Z`) : null;
  const T = L.time;
  const timeStatus = {
    text: !tt.at || !dateLabel ? T.viewingNow : (tt.mode === "recorded" ? T.viewingRecorded : T.viewingValid).replace("{date}", dateLabel),
    past: tt.at !== null,
  };
  const timeForm = <TimeTravelForm locale={locale} tt={tt} labels={L.time} />;
  const requested = nodeParam.safeParse(sp.node);
  const initialSelected = requested.success && nodes.some((n) => n.id === requested.data) ? requested.data : null;

  return (
    <>
      {nodes.length === 0 && (
        <>
          {timeForm}
          <p className="brain-time-status" role="status" data-past={timeStatus.past ? "1" : "0"}>
            {timeStatus.text}
          </p>
        </>
      )}
      {nodes.length === 0 ? (
        tt.at ? (
          <EmptyState
            title={L.emptyPast.title}
            text={L.emptyPast.text}
            action={
              <LinkButton href={`/${locale}/brain`} variant="line">
                {L.emptyPast.now}
              </LinkButton>
            }
          />
        ) : (
          <EmptyState
            title={L.empty.title}
            text={L.empty.text}
            action={
              <div className="brain-empty-actions">
                <LinkButton href={`/${locale}/memories/new`} variant="solid">
                  {L.empty.newMemory}
                </LinkButton>
                <LinkButton href={`/${locale}/inbox`} variant="line">
                  {L.empty.inbox}
                </LinkButton>
              </div>
            }
          />
        )
      ) : (
        <BrainView
          // Remount on a new as-of point so selection and cached evidence never leak across times.
          key={`${tt.mode}:${tt.at ?? "now"}`}
          model={{ ...model, nodes }}
          locale={locale}
          labels={L}
          editable={tt.at === null}
          evidenceSys={tt.asOf.sys}
          initialSelected={initialSelected}
          timeForm={timeForm}
          timeStatus={timeStatus}
        />
      )}
    </>
  );
}

/** Minimal GET form for ?mode=&at=. */
function TimeTravelForm({ locale, tt, labels: T }: { locale: Locale; tt: TimeTravel; labels: Labels["time"] }) {
  return (
    <Form action={`/${locale}/brain`} className="brain-time" aria-label={T.legend}>
      <fieldset className="brain-time-mode">
        <legend className="label">{T.mode}</legend>
        <label className="brain-choice">
          <input type="radio" name="mode" value="recorded" defaultChecked={tt.mode === "recorded"} />
          <span>{T.recorded}</span>
        </label>
        <label className="brain-choice">
          <input type="radio" name="mode" value="valid" defaultChecked={tt.mode === "valid"} />
          <span>{T.valid}</span>
        </label>
      </fieldset>
      <DateField id="brain-at" name="at" locale={locale} label={T.date} defaultValue={tt.at ?? ""} />
      <div className="brain-time-actions">
        <Button type="submit" variant="line">
          {T.apply}
        </Button>
        {tt.at && (
          <Link href={`/${locale}/brain`} className="btn btn-quiet">
            {T.now}
          </Link>
        )}
      </div>
    </Form>
  );
}

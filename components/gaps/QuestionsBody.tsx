import Link from "next/link";
import { EmptyState, ErrorState } from "@/components/ui/State";
import type { Locale } from "@/lib/i18n/config";
import type { Dictionary } from "@/lib/i18n/get-dictionary";
import { askAgainAction } from "@/lib/gaps/actions";
import { LIMITS } from "@/lib/gaps/engine";
import { answerStates, loadGaps } from "@/lib/gaps/service";
import { dayWords, questionView } from "@/lib/gaps/view";
import { context, openConflictCounts } from "@/lib/memory/service";
import { Desk } from "./Desk";

export async function QuestionsBody({ searchParams, locale, t }: { searchParams: Promise<Record<string, string | string[] | undefined>>; locale: Locale; t: Dictionary }) {
  const G = t.gaps;
  const day = dayWords(locale);
  const ctx = await context();
  let loaded, answers, conflicts;
  try {
    loaded = await loadGaps(ctx);
    [answers, conflicts] = await Promise.all([answerStates(ctx, loaded.rows), openConflictCounts(ctx)]);
  } catch {
    return <ErrorState title={G.loadError} />;
  }
  const { input, rows, gaps } = loaded;
  const { pending, rejected } = answers;
  const visible = gaps.slice(0, LIMITS.visible);
  const wanted = (await searchParams).q;
  const current = visible.find((g) => g.fingerprint === wanted) ?? visible[0];
  const others = visible.filter((g) => g !== current);
  const handled = rows.filter((r) => !pending.some((p) => p.batch.id === r.batch_id)).slice(0, 20);
  // The page was rendered at input.now: one clock for the whole screen.
  const nextBack = rows.filter((r) => r.status === "snoozed" && r.snooze_until && r.snooze_until > input.now).map((r) => r.snooze_until!).sort()[0];
  const open = conflicts.contradiction + conflicts.tension;

  return (
    <div className="qs-body">
      <Desk
        locale={locale}
        labels={G}
        question={current ? questionView(current, input, t, locale) : null}
        position={visible.length > 1 && current ? G.position.replace("{n}", String(visible.indexOf(current) + 1)).replace("{total}", String(visible.length)) : null}
        pending={pending.map(({ question, batch }) => ({
          batchId: batch.id, question,
          items: batch.items.filter((i) => i.status === "pending" && !i.redacted).map((i) => ({
            id: i.id,
            kind: i.change ? G.pending.kinds[i.change.changeType] : i.link ? G.pending.kinds.link : G.pending.kinds.memory,
            before: i.change?.before ?? null,
            after: i.change && i.change.changeType !== "retract" ? { title: i.change.title, content: i.change.content } : i.memory ? { title: i.memory.title, content: i.memory.content } : null,
            memory: i.memory ? { kind: i.memory.kind, epistemic_status: i.memory.epistemic, valid_from: i.memory.validFrom, valid_to: i.memory.validTo } : null,
            link: i.link ? { from: i.link.from.title, relation: t.inbox.relations[i.link.relation as keyof typeof t.inbox.relations] ?? i.link.relation, to: i.link.to.title } : null,
            starts: i.change?.changeType === "update" && i.change.validFrom ? G.pending.starts.replace("{date}", day(i.change.validFrom)) : null,
          })),
        }))}
      />

      {!current && (
        input.versions.length === 0 ? (
          <EmptyState title={G.empty.start} action={<Link href={`/${locale}/memories/new`} className="btn btn-line">{G.empty.add}</Link>} />
        ) : (
          <EmptyState title={G.empty.title} text={nextBack ? G.empty.snoozed.replace("{date}", day(nextBack)) : G.empty.text} />
        )
      )}

      {others.length > 0 && (
        <nav className="qs-next" aria-labelledby="qs-next-h">
          <h2 id="qs-next-h" className="label">{G.next}</h2>
          <ul>
            {others.map((g) => (
              <li key={g.fingerprint}>
                <Link href={`/${locale}/questions?q=${encodeURIComponent(g.fingerprint)}`} dir="auto">
                  {questionView(g, input, t, locale).question}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      )}

      {(handled.length > 0 || open > 0) && (
        <footer className="qs-foot">
          {handled.length > 0 && (
            <details className="qs-history">
              <summary>
                {G.history.title} <bdi className="latin">{handled.length}</bdi>
              </summary>
              <ul>
                {handled.map((r) => (
                  <li key={r.id}>
                    <span dir="auto">{r.question ?? G.history.removed}</span>
                    <span className="qs-history-status">{rejected.has(r.id) ? G.history.rejected : G.history.status[r.status].replace("{date}", r.snooze_until ? day(r.snooze_until) : "")}</span>
                    {((r.status !== "answered" && r.status !== "premise_rejected") || rejected.has(r.id)) && (
                      <form action={askAgainAction}>
                        <input type="hidden" name="id" value={r.id} />
                        <button type="submit" className="btn btn-quiet">
                          {G.history.undo}
                          <span className="sr-only">: {r.question}</span>
                        </button>
                      </form>
                    )}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {open > 0 && (
            <Link href={`/${locale}/evolution/conflicts`} className="qs-conflicts">
              {G.conflicts} <bdi className="latin">{open}</bdi>
            </Link>
          )}
        </footer>
      )}
    </div>
  );
}

import Link from "next/link";
import { connection } from "next/server";
import type { ReactNode } from "react";
import { EvidenceMark, SectionHead } from "@/components/ui/State";
import { DateField } from "@/components/ui/DateField";
import { diffLinks, diffMemories } from "@/lib/diff/snapshot";
import { diffWords } from "@/lib/diff/text";
import { parseTimeTravel, type TimeMode } from "@/lib/memory/asof";
import { context, snapshotPair } from "@/lib/memory/service";
import type { KnowledgeAtRow, LinkAtRow } from "@/lib/supabase/types";
import type { Dictionary } from "@/lib/i18n/get-dictionary";
import type { Locale } from "@/lib/i18n/config";
import { cleanTitle } from "@/lib/text/brief";
import { DiffText } from "./parts";
import { addDays, arrow, fill, fmtDay, fmtNumber, todayUTC } from "./format";

type Search = Record<string, string | string[] | undefined>;
const LIST_MAX = 60;
const SHOWN = 6; // the rest of each list opens on demand

/**
 * Snapshot diff: knowledge and links at two points, each read through knowledge_at /
 * links_at with the same mode, compared by lib/diff/snapshot (same rule as SQL diff_snapshots).
 */
export async function CompareBody({ searchParams, locale, t }: { searchParams: Promise<Search>; locale: Locale; t: Dictionary }) {
  const E = t.evolution;
  const C = E.compare;
  const M = t.memory;
  const sp = await searchParams;
  await connection(); // today is read at request time
  const today = todayUTC();
  const mode: TimeMode = sp.mode === "valid" ? "valid" : "recorded";
  const pa = parseTimeTravel({ mode, at: typeof sp.a === "string" ? sp.a : addDays(today, -30) });
  const pb = parseTimeTravel({ mode, at: typeof sp.b === "string" ? sp.b : today });
  const valid = Boolean(pa.at && pb.at && pa.at < pb.at);

  const form = (
    <form method="get" className="cmp-form">
      <fieldset className="tt-modes">
        <legend className="label">{E.time.legend}</legend>
        {(["recorded", "valid"] as const).map((m) => (
          <label key={m} className="tt-mode">
            <input type="radio" name="mode" value={m} defaultChecked={mode === m} />
            <span className="tt-mode-name">{m === "recorded" ? E.time.recorded : E.time.valid}</span>
            <span className="tt-mode-hint">{m === "recorded" ? E.time.recordedHint : E.time.validHint}</span>
          </label>
        ))}
      </fieldset>
      <div className="mem-form-row">
        <DateField id="cmp-a" name="a" locale={locale} label={C.a} max={today} defaultValue={pa.at ?? ""} required />
        <DateField id="cmp-b" name="b" locale={locale} label={C.b} max={today} defaultValue={pb.at ?? ""} required />
      </div>
      <button type="submit" className="btn btn-solid">
        {C.submit}
      </button>
    </form>
  );

  if (!valid) {
    return (
      <>
        {form}
        <p className="field-error" role="alert">
          {C.invalid}
        </p>
      </>
    );
  }

  const ctx = await context();
  const snap = await snapshotPair(ctx, pa.asOf, pb.asOf);
  const mem = diffMemories(snap.a.knowledge, snap.b.knowledge);
  const links = diffLinks(snap.a.links, snap.b.links);
  const titles = new Map<string, string>();
  for (const k of [...snap.a.knowledge, ...snap.b.knowledge]) titles.set(k.memory_id, cleanTitle(k.title, locale));
  const n = (x: number) => fmtNumber(x, locale);
  const memLink = (k: KnowledgeAtRow) => (
    <Link className="mem-link" href={`/${locale}/memories/${k.memory_id}`} dir="auto">
      {cleanTitle(k.title, locale)}
    </Link>
  );
  const linkLine = (l: LinkAtRow) => (
    <>
      <Link className="mem-link" href={`/${locale}/memories/${l.from_memory_id}`} dir="auto">
        {titles.get(l.from_memory_id) ?? "—"}
      </Link>{" "}
      <span className="label">{E.relation[l.relation_type]}</span>{" "}
      <Link className="mem-link" href={`/${locale}/memories/${l.to_memory_id}`} dir="auto">
        {titles.get(l.to_memory_id) ?? "—"}
      </Link>
      <span className="muted"> — <bdi dir="auto">{l.reason}</bdi></span>
    </>
  );
  const more = (total: number) => (total > LIST_MAX ? <li className="muted">{fill(C.more, { n: n(total - LIST_MAX) })}</li> : null);

  const listOf = (items: ReactNode[], className: string, end: ReactNode) => (
    <>
      <ul className={className}>{items.slice(0, SHOWN)}</ul>
      {items.length > SHOWN && (
        <details className="fold">
          <summary>{fill(C.rest, { n: n(items.length - SHOWN) })}</summary>
          <ul className={className}>{items.slice(SHOWN)}{end}</ul>
        </details>
      )}
    </>
  );
  const changedLinks = links.added.length + links.removed.length + links.changed.length;

  return (
    <>
      {form}
      <p className="cmp-summary display display-sm" role="status">
        <bdi>{fmtDay(pa.at as string, locale)}</bdi> {arrow(locale)} <bdi>{fmtDay(pb.at as string, locale)}</bdi>
      </p>
      <p className="label">
        {fill(C.summary, { added: n(mem.added.length), removed: n(mem.removed.length), changed: n(mem.changed.length) })}
      </p>

      <section className="mem-section" aria-labelledby="cmp-mem">
        <SectionHead id="cmp-mem" label={C.memories} />
        {mem.added.length + mem.removed.length + mem.changed.length === 0 ? (
          <p className="muted">{C.none}</p>
        ) : (
          <div className="cmp-cols">
            {(["added", "removed"] as const).filter((k) => mem[k].length > 0).map((kind) => (
              <div key={kind}>
                <h3 className="label cmp-h" data-kind={kind}>
                  {C[kind]} · {n(mem[kind].length)}
                </h3>
                {listOf(mem[kind].slice(0, LIST_MAX).map((k) => (
                  <li key={k.memory_id} data-kind={kind}>
                    <span className="sr-only">{C[kind]}: </span>
                    {memLink(k)}
                  </li>
                )), "cmp-list", more(mem[kind].length))}
              </div>
            ))}
          </div>
        )}
        {mem.changed.length > 0 && (
          <>
            <h3 className="label cmp-h" data-kind="changed">
              {C.changed} · {n(mem.changed.length)}
            </h3>
            {listOf(mem.changed.slice(0, LIST_MAX).map(({ before, after }) => (
              <li key={after.memory_id} className="paper">
                <p className="mem-diff-head">
                  {memLink(after)}
                  <Link className="btn btn-quiet" href={`/${locale}/memories/${after.memory_id}?a=${before.version_no}&b=${after.version_no}#diff`}>
                    {C.openDiff}
                  </Link>
                </p>
                <details className="fold">
                  <summary>{C.whatChanged}</summary>
                  {before.title !== after.title && <DiffText ops={diffWords(before.title, after.title).ops} M={M} />}
                  <DiffText ops={diffWords(before.content, after.content).ops} M={M} />
                </details>
              </li>
            )), "cmp-changed", more(mem.changed.length))}
          </>
        )}
      </section>

      {changedLinks > 0 && (
        <details className="fold">
          <summary>{C.links} · {n(changedLinks)}</summary>
          <ul className="cmp-list">
            {links.added.slice(0, LIST_MAX).map((l) => (
              <li key={`a-${l.link_id}`} data-kind="added">
                <EvidenceMark kind="fact">{C.added}</EvidenceMark> {linkLine(l)}
              </li>
            ))}
            {links.removed.slice(0, LIST_MAX).map((l) => (
              <li key={`r-${l.link_id}`} data-kind="removed">
                <EvidenceMark kind="outdated">{C.removed}</EvidenceMark> {linkLine(l)}
              </li>
            ))}
            {links.changed.slice(0, LIST_MAX).map(({ before, after }) => (
              <li key={`c-${after.link_id}`} data-kind="changed">
                <EvidenceMark kind="inference">{C.changed}</EvidenceMark> {linkLine(after)}
                <span className="muted">
                  {" "}
                  ({C.reasonBefore}: {before.reason})
                </span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

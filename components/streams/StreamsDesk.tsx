"use client";

import Link from "next/link";
import { useRef, useState, useTransition, type ReactNode } from "react";
import { fmt } from "@/components/inbox/format";
import { Button } from "@/components/ui/Button";
import { Drawer } from "@/components/ui/Drawer";
import { choicesAction, disconnectAction, effectAction, followAction, pauseAction, streamAiAction, syncAction } from "@/lib/connectors/actions";
import type { Effect, Overview, Stream } from "@/lib/connectors/service";
import type { Provider } from "@/lib/connectors/types";
import { dateLocale, type Locale } from "@/lib/i18n/config";
import type { DictionaryShape } from "@/lib/i18n/dictionaries/ar";

export type StreamLabels = DictionaryShape["streams"];
/** An assistant that sends knowledge (Claude, ChatGPT): its state, what it did last, and how much of it was accepted. */
export type ToolRow = { key: string; name: string; state: "active" | "waiting" | "off"; status: string; line: string; accepted: number };
type Row = { key: string; provider: Provider; stream: Stream | null; available: boolean };
type State = "off" | "unavailable" | "empty" | "active" | "waiting" | "paused" | "needs_reauth" | "disconnected";

const stateOf = (r: Row): State =>
  !r.stream ? (r.available ? "off" : "unavailable")
    : r.stream.status !== "active" ? r.stream.status
      : !r.stream.resources.length ? "empty"
        : r.stream.pending ? "waiting" : "active";

/** With the paper brain («مصادر المعرفة»): what feeds it, each stream as wide as what the owner accepted from it.
 *  Without it (settings): the same rows, with everything that connects, limits and ends them. */
export function StreamsDesk({ data, opened, labels: L, locale, mark, tools = [] }: { data: Overview; opened: string | null; labels: StreamLabels; locale: Locale; mark?: ReactNode; tools?: ToolRow[] }) {
  const [openId, setOpenId] = useState<string | null>(opened);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const all: Row[] = data.providers.flatMap(({ provider, available }): Row[] => {
    const mine = data.streams.filter((s) => s.provider === provider);
    return mine.length ? mine.map((stream) => ({ key: stream.id, provider, stream, available })) : [{ key: provider, provider, stream: null, available }];
  });
  // A service this deployment cannot connect is named as postponed, never drawn as a source.
  const rows = mark ? all.filter((r) => r.stream || r.available) : all;
  const deferred = all.filter((r) => !rows.includes(r)).map((r) => L.providers[r.provider].name);
  const Name = mark ? "h2" : "h4";
  const manage = !mark;
  const settings = `/${locale}/settings`;
  const current = data.streams.find((s) => s.id === openId) ?? null;

  async function sync(s: Stream) {
    setBusyId(s.id);
    setNotice(L.syncing);
    try {
      const r = await syncAction(s.id, "manual");
      setNotice(r.ok ? summary(r.counts, r.error, L, locale) : L.syncErrors[r.error]);
    } catch {
      setNotice(L.syncErrors.failed);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <section className="st-desk" aria-label={L.listLabel}>
      <div className="st-map" data-plain={mark ? undefined : ""} style={{ ["--rows" as string]: rows.length }}>
        <ul className="st-list">
          {tools.map((r) => (
            <li key={r.key} className="st-row" data-state={r.state}>
              <div className="st-row-main">
                <Name className="st-name"><bdi className="latin">{r.name}</bdi></Name>
                <p className="st-state label">{r.status}{r.accepted > 0 && ` · ${fmt(L.accepted, { n: r.accepted }, locale)}`}</p>
                {r.line && <p className="field-hint" suppressHydrationWarning>{r.line}</p>}
              </div>
            </li>
          ))}
          {rows.map((r) => {
            const state = stateOf(r);
            const s = r.stream;
            return (
              <li key={r.key} className="st-row" data-state={state}>
                <div className="st-row-main">
                  <Name className="st-name"><bdi className="latin">{L.providers[r.provider].name}</bdi></Name>
                  <p className="st-what">{s ? <bdi>{s.label}</bdi> : L.providers[r.provider].what}</p>
                  <p className="st-state label">{busyId === s?.id && s ? L.syncing : L.states[state].replace("{n}", String(s?.pending ?? 0))}{s && s.accepted > 0 && ` · ${fmt(L.accepted, { n: s.accepted }, locale)}`}</p>
                  {s?.runs[0] && s.runs[0].status !== "running" && (
                    <p className="field-hint"><time dateTime={s.runs[0].startedAt} suppressHydrationWarning>{new Intl.DateTimeFormat(dateLocale[locale], { dateStyle: "medium", timeStyle: "short" }).format(new Date(s.runs[0].startedAt))}</time>: {summary(s.runs[0].counts, s.runs[0].error, L, locale)}</p>
                  )}
                </div>
                <div className="st-row-actions">
                  {/* A plain link: the provider's own sign-in page opens, and nothing is prefetched. */}
                  {manage && !s && r.available && !data.demo && <a className="btn btn-solid" href={`/api/connect/${r.provider}/start`}>{L.connect}</a>}
                  {manage && s && (s.status === "needs_reauth" || s.status === "disconnected") && r.available && <a className="btn btn-solid" href={`/api/connect/${r.provider}/start`}>{L.reconnect}</a>}
                  {s && s.status === "active" && s.resources.length > 0 && (
                    <Button variant="line" disabled={busyId !== null} onClick={() => sync(s)}>{L.sync}</Button>
                  )}
                  {!manage && s && (state === "needs_reauth" || state === "empty") && <Link className="btn btn-line" href={`${settings}?stream=${s.id}#set-connections`}>{L.toSettings}</Link>}
                  {manage && s && <Button variant={s.status === "active" && !s.resources.length ? "solid" : "quiet"} onClick={() => setOpenId(s.id)}>{s.status === "active" && !s.resources.length ? L.choose[r.provider] : L.manage}</Button>}
                </div>
              </li>
            );
          })}
        </ul>
        {mark && <Flows lines={[
          ...tools.map((r) => ({ key: r.key, state: r.state, accepted: r.state === "off" ? null : r.accepted, busy: false })),
          ...rows.map((r) => ({ key: r.key, state: stateOf(r), accepted: r.stream ? r.stream.accepted : null, busy: r.stream !== null && busyId === r.stream.id })),
        ]} />}
        {mark && <div className="st-mind">{mark}</div>}
      </div>
      {deferred.length > 0 && <p className="field-hint">{L.deferred.replace("{list}", deferred.join("، "))}</p>}
      <p className="st-notice" role="status" aria-live="polite">{notice}</p>
      {data.demo && <p className="field-hint">{L.demo}</p>}
      <Drawer open={current !== null} onClose={() => setOpenId(null)} title={current ? L.providers[current.provider].name : ""} closeLabel={L.close}>
        {current && <Sheet key={current.id} s={current} data={data} labels={L} locale={locale} busy={busyId === current.id} onSync={() => sync(current)} onGone={(text) => { setOpenId(null); setNotice(text); }} />}
      </Drawer>
    </section>
  );
}

function Flows({ lines }: { lines: { key: string; state: State; accepted: number | null; busy: boolean }[] }) {
  return (
    <svg className="st-flows" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true" focusable="false">
      {lines.map(({ key, state, accepted, busy }, i) => {
        const y = ((i + 0.5) / lines.length) * 100;
        const d = `M100 ${y} C 60 ${y}, 45 50, 0 50`;
        if (accepted === null) return null; // nothing flows from what is not connected
        const width = 1.25 + Math.min(7, Math.log2(accepted + 1) * 1.6);
        return (
          <g key={key} data-state={state} data-busy={busy ? "" : undefined}>
            <path className="st-flow" d={d} pathLength={100} style={{ strokeWidth: width }} />
            {state === "waiting" && <path className="st-flow-new" d={`M100 ${y + 2.5} C 60 ${y + 2.5}, 45 53, 0 53`} pathLength={100} />}
          </g>
        );
      })}
    </svg>
  );
}

function summary(c: Record<string, number>, error: string | null, L: StreamLabels, locale: Locale): string {
  const said = (["new", "changed", "corrected", "known", "gone"] as const).filter((k) => c[k]).map((k) => fmt(L.counts[k], { n: c[k] }, locale));
  const left = (["irrelevant", "sensitive", "suspicious"] as const).filter((k) => c[k]).map((k) => fmt(L.counts[k], { n: c[k] }, locale));
  // A reading that stopped early cannot say "nothing new".
  const parts = said.length ? [said.join("، ") + "."] : error ? [] : [L.counts.nothing];
  if (left.length) parts.push(`${L.counts.left} ${left.join("، ")}.`);
  if (c.waiting) parts.push(L.counts.waiting);
  if (error) parts.push(errorText(error, L));
  return parts.join(" ");
}
const errorText = (code: string, L: StreamLabels) => (L.errors as Record<string, string>)[code] ?? L.errors.failed;

function Sheet({ s, data, labels: L, locale, busy, onSync, onGone }: { s: Stream; data: Overview; labels: StreamLabels; locale: Locale; busy: boolean; onSync: () => void; onGone: (text: string) => void }) {
  const P = L.providers[s.provider];
  const [choices, setChoices] = useState<{ externalId: string; name: string; note: string | null; followed: boolean }[] | null>(null);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [text, setText] = useState("");
  const [wait, start] = useTransition();
  const [remove, setRemove] = useState(false);
  const google = s.provider !== "github";
  const [effect, setEffect] = useState<Effect | null>(null);
  const [keep, setKeep] = useState<Set<string>>(new Set());
  const confirm = useRef<HTMLDialogElement>(null);
  const live = s.status === "active" || s.status === "paused";
  const when = (iso: string) => new Intl.DateTimeFormat(dateLocale[locale], { dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));

  const run = (work: () => Promise<void>) => start(async () => {
    setText("");
    try {
      await work();
    } catch {
      setText(L.errors.failed);
    }
  });
  const load = () => run(async () => {
    const r = await choicesAction(s.id);
    if (!r.ok) return setText(errorText(r.error, L));
    setChoices(r.choices);
    setPicked(new Set(r.choices.filter((c) => c.followed).map((c) => c.externalId)));
  });
  const save = () => run(async () => {
    const r = await followAction(s.id, [...picked]);
    if (!r.ok) return setText(errorText(r.error, L));
    setChoices(null);
    setText(L.saved);
    if (picked.size) onSync();
  });
  /** For Google the effect on knowledge is shown before anything can be confirmed. */
  const look = async () => {
    setEffect(null);
    const r = await effectAction(s.id);
    if (!r.ok) {
      confirm.current?.close();
      return setText(L.errors.failed);
    }
    setEffect(r);
  };
  const ask = () => {
    confirm.current?.showModal();
    if (google) run(look);
  };
  const off = () => run(async () => {
    const r = await disconnectAction(s.id, { removeImported: remove, keep: [...keep], seen: effect?.items.map((i) => i.id) ?? [] });
    if (r.changed) {
      setText(L.disconnect.changed);
      return look();
    }
    confirm.current?.close();
    if (!r.ok) return setText(L.disconnect.failed);
    onGone([L.disconnect.done, r.shared ? L.disconnect.shared : r.revoked ? L.disconnect.revoked : P.manual, r.removed !== null ? fmt(L.disconnect.removed, { n: r.removed }, locale) : ""].filter(Boolean).join(" "));
  });

  return (
    <div className="st-sheet">
      <p><bdi>{s.label}</bdi></p>
      {s.status === "needs_reauth" && <p className="field-error">{L.errors.reauth}</p>}
      {s.retryAt && <p className="field-hint">{L.retryAt} <time dateTime={s.retryAt} suppressHydrationWarning>{when(s.retryAt)}</time></p>}

      <section>
        <h3 className="label">{L.follows}</h3>
        {s.resources.length === 0 && !choices && <p className="field-hint">{P.none}</p>}
        {!choices && s.resources.length > 0 && (
          <ul className="st-res">
            {s.resources.map((r) => (
              <li key={r.id}>
                <bdi>{r.name}</bdi>
                {r.gone && <span className="field-hint">{L.gone}</span>}
                {!r.gone && r.error && <span className="field-error">{errorText(r.error, L)}</span>}
              </li>
            ))}
          </ul>
        )}
        {choices && (
          <fieldset className="st-choices">
            <legend className="field-hint">{P.pick}</legend>
            {choices.length === 0 && <p>{P.nothing}</p>}
            {choices.map((c) => (
              <label key={c.externalId} className="st-choice">
                <input type="checkbox" checked={picked.has(c.externalId)} disabled={wait} onChange={() => setPicked((x) => { const n = new Set(x); if (!n.delete(c.externalId)) n.add(c.externalId); return n; })} />
                <span><bdi>{c.name}</bdi>{c.note && <span className="field-hint" dir="auto">{c.note}</span>}</span>
              </label>
            ))}
            <div className="st-actions">
              <Button variant="solid" disabled={wait || picked.size > 20} onClick={save}>{wait ? L.working : L.save}</Button>
              <Button variant="quiet" disabled={wait} onClick={() => setChoices(null)}>{L.cancel}</Button>
            </div>
          </fieldset>
        )}
        {live && !choices && (
          <div className="st-actions">
            {s.provider !== "google_drive" && <Button variant="line" disabled={wait} onClick={load}>{wait ? L.working : L.choose[s.provider]}</Button>}
            {s.provider === "google_drive" && s.resources.length > 0 && <Button variant="line" disabled={wait} onClick={load}>{L.editFiles}</Button>}
            {s.provider === "google_drive" && <a className="btn btn-line" href={`/api/connect/${s.provider}/start`}>{L.choose.google_drive}</a>}
            {s.provider === "github" && data.installUrl && <a className="btn btn-quiet" href={data.installUrl} target="_blank" rel="noopener noreferrer">{L.install}</a>}
          </div>
        )}
      </section>

      <section>
        <h3 className="label">{L.permissions}</h3>
        <dl className="st-perms">
          <div><dt>{L.perm.import}</dt><dd>{P.reads}</dd></div>
          <div>
            <dt>{L.perm.ai}</dt>
            <dd>
              {s.aiAccess === "private" ? L.perm.aiOff : L.perm.aiOn}
              {s.status !== "disconnected" && <Button variant="quiet" disabled={wait} onClick={() => run(async () => { if (!(await streamAiAction(s.id, s.aiAccess === "private")).ok) setText(L.errors.failed); })}>{s.aiAccess === "private" ? L.perm.allow : L.perm.stop}</Button>}
            </dd>
          </div>
          <div><dt>{L.perm.share}</dt><dd>{L.perm.shareOff}</dd></div>
        </dl>
      </section>

      <section>
        <h3 className="label">{L.log}</h3>
        {s.runs.length === 0 && <p className="field-hint">{L.never}</p>}
        <ul className="st-log">
          {s.runs.map((r) => (
            <li key={r.id}>
              <time className="label" dateTime={r.startedAt} suppressHydrationWarning>{when(r.startedAt)}</time>
              <span>{r.status === "running" ? L.syncing : summary(r.counts, r.error, L, locale)}</span>
            </li>
          ))}
        </ul>
      </section>

      <p role="status" aria-live="polite" className="st-notice">{text}</p>
      <div className="st-actions">
        {s.status === "active" && s.resources.length > 0 && <Button variant="solid" disabled={busy || wait} onClick={onSync}>{busy ? L.syncing : L.sync}</Button>}
        {live && <Button variant="quiet" disabled={wait} onClick={() => run(async () => { if (!(await pauseAction(s.id, s.status === "active")).ok) setText(L.errors.failed); })}>{s.status === "active" ? L.pause : L.resume}</Button>}
        <Button variant="quiet" disabled={wait} onClick={ask}>{s.status === "disconnected" ? L.disconnect.remove : L.disconnect.action}</Button>
      </div>
      <dialog ref={confirm} className="confirm" aria-labelledby="st-off-h">
        <div className="confirm-body">
          <h2 id="st-off-h" className="display display-sm">{L.disconnect.title}</h2>
          {google ? (
            <>
              <p>{L.disconnect.google}</p>
              {!effect && <p role="status">{L.disconnect.counting}</p>}
              {effect && <GoogleEffect effect={effect} keep={keep} onKeep={(id) => setKeep((x) => { const n = new Set(x); if (!n.delete(id)) n.add(id); return n; })} labels={L} locale={locale} />}
            </>
          ) : (
            <>
              <p>{L.disconnect.text}</p>
              <label className="st-choice">
                <input type="checkbox" checked={remove} onChange={(e) => setRemove(e.target.checked)} />
                <span>{L.disconnect.removeToo}<span className="field-hint">{L.disconnect.removeHint}</span></span>
              </label>
            </>
          )}
          <div className="confirm-actions">
            <Button variant="quiet" onClick={() => confirm.current?.close()}>{L.cancel}</Button>
            <Button variant="solid" disabled={wait || (google ? !effect : s.status === "disconnected" && !remove)} onClick={off}>{wait ? L.working : L.disconnect.confirm}</Button>
          </div>
        </div>
      </dialog>
    </div>
  );
}

/** What disconnecting a Google service does to the owner's knowledge, item by item. */
function GoogleEffect({ effect, keep, onKeep, labels: L, locale }: { effect: Effect; keep: Set<string>; onKeep: (id: string) => void; labels: StreamLabels; locale: Locale }) {
  const D = L.disconnect;
  const of = (what: Effect["items"][number]["what"]) => effect.items.filter((i) => i.what === what);
  return (
    <div className="st-effect">
      <p>{fmt(D.originals, { n: effect.originals }, locale)} {fmt(D.waiting, { n: effect.waiting }, locale)}</p>
      {of("gone").length > 0 && (
        <fieldset className="st-choices">
          <legend>{D.gone}</legend>
          <p className="field-hint">{D.goneHint}</p>
          {of("gone").map((i) => (
            <label key={i.id} className="st-choice">
              <input type="checkbox" checked={keep.has(i.id)} onChange={() => onKeep(i.id)} />
              <span><bdi>{i.title || D.untitled}</bdi><span className="field-hint">{keep.has(i.id) ? D.kept : D.deleted}</span></span>
            </label>
          ))}
        </fieldset>
      )}
      {of("back").length > 0 && <div><p>{D.back}</p><ul className="st-log">{of("back").map((i) => <li key={i.id}><bdi>{i.title}</bdi></li>)}</ul></div>}
      {of("stays").length > 0 && <div><p>{D.stays}</p><ul className="st-log">{of("stays").map((i) => <li key={i.id}><bdi>{i.title}</bdi></li>)}</ul></div>}
      <p className="field-hint">{D.derived}</p>
      {effect.shared && <p className="field-hint">{D.sharedFirst}</p>}
    </div>
  );
}

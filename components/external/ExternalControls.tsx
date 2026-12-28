"use client";

import Link from "next/link";
import { useRef, useState, useTransition } from "react";
import { fmt } from "@/components/inbox/format";
import { Button } from "@/components/ui/Button";
import { Drawer } from "@/components/ui/Drawer";
import { TextField } from "@/components/ui/Field";
import { endAccessAction, scopesAction, shareAction, shareNewAction } from "@/lib/external/actions";
import type { AppRead, External, ExternalApp } from "@/lib/external/service";
import { dateLocale, type Locale } from "@/lib/i18n/config";
import type { DictionaryShape } from "@/lib/i18n/dictionaries/ar";
import type { MemoryKind } from "@/lib/supabase/types";

type Labels = DictionaryShape["external"];
type Known = "claude" | "chatgpt";
/** The two assistants, by the host their identity comes from, and the page where each one adds a connector. */
const TOOLS: Record<Known, { name: string; host: string; add: string }> = {
  claude: { name: "Claude", host: "claude.ai", add: "https://claude.ai/customize/connectors" },
  chatgpt: { name: "ChatGPT", host: "chatgpt.com", add: "https://chatgpt.com/plugins" },
};
const SCOPES = ["knowledge:read", "evidence:read", "history:read", "knowledge:propose"] as const;
type Open = { what: "share" } | { what: "add"; tool: Known } | { what: "app"; id: string } | null;

/** Assistants that read and suggest: who, what each may do, what is shared, and what each did. */
export function ExternalControls({ data, address, local, labels: L, kinds, locale }: { data: External; address: string | null; local: boolean; labels: Labels; kinds: Record<MemoryKind, string>; locale: Locale }) {
  const [open, setOpen] = useState<Open>(null);
  const [notice, setNotice] = useState("");
  const [wait, start] = useTransition();
  const shared = data.items.filter((i) => i.shared).length;
  const live = data.apps.filter((a) => !a.ended);
  const ended = data.apps.filter((a) => a.ended);
  const show = (o: Open) => { setNotice(""); setOpen(o); };
  const off = (Object.keys(TOOLS) as Known[]).filter((k) => !live.some((a) => a.host === TOOLS[k].host));
  const app = open?.what === "app" ? data.apps.find((a) => a.id === open.id) : undefined;
  const title = open?.what === "share" ? L.choose : open?.what === "add" ? TOOLS[open.tool].name : app?.name ?? "";
  return (
    <div className="ext-tools">
      <ul className="st-list">
        {live.map((a) => (
          <li key={a.id} className="st-row" data-state="active">
            <div className="st-row-main">
              <h4 className="st-name"><bdi className="latin">{a.name}</bdi></h4>
              <p className="st-what">{can(a.scopes, L)}</p>
              <p className="st-state label" suppressHydrationWarning>{L.connected} · {last(a, L, locale)}</p>
            </div>
            <div className="st-row-actions"><Button variant="quiet" onClick={() => show({ what: "app", id: a.id })}>{L.manage}</Button></div>
          </li>
        ))}
        {off.map((k) => (
          <li key={k} className="st-row" data-state="off">
            <div className="st-row-main">
              <h4 className="st-name"><bdi className="latin">{TOOLS[k].name}</bdi></h4>
              <p className="st-what">{L.what}</p>
              <p className="st-state label">{L.notConnected}</p>
            </div>
            {!data.demo && <div className="st-row-actions"><Button variant="solid" onClick={() => show({ what: "add", tool: k })}>{L.connect}</Button></div>}
          </li>
        ))}
      </ul>
      <p className="st-notice" role="status" aria-live="polite">{notice}</p>
      {data.demo && <p className="field-hint">{L.demo}</p>}

      <details className="fold">
      <summary>{L.whatTitle}</summary>
      <p>{shared ? fmt(L.sharedCount, { n: shared }, locale) : L.sharedNone}</p>
      {!data.demo && (
        <label className="st-choice">
          <input type="checkbox" checked={data.shareNew} disabled={wait} onChange={(e) => { const on = e.target.checked; start(async () => { const r = await shareNewAction(on).catch(() => ({ ok: false })); setNotice(r.ok ? (on ? L.shareNewOn : L.shareNewOff) : L.failed); }); }} />
          <span>{L.shareNew}<span className="field-hint">{L.shareNewHint}</span></span>
        </label>
      )}
      <Button variant="line" onClick={() => show({ what: "share" })}>{L.choose}</Button>
      </details>

      {ended.length > 0 && (
        <details className="fold">
          <summary>{L.endedTitle}</summary>
          <ul className="ext-apps">{ended.map((a) => (
            <li key={a.id}>
              <h4 className="st-name"><bdi className="latin">{a.name}</bdi></h4>
              <Log reads={a.reads} labels={L} locale={locale} />
            </li>
          ))}</ul>
        </details>
      )}
      <Drawer open={open !== null && (open.what !== "app" || Boolean(app))} onClose={() => setOpen(null)} title={title} closeLabel={L.close}>
        {open?.what === "share" && <Chooser data={data} labels={L} kinds={kinds} locale={locale} onSaved={() => { setOpen(null); setNotice(L.saved); }} />}
        {open?.what === "add" && <Connect tool={open.tool} address={address} local={local} labels={L} />}
        {app && <App key={app.id} app={app} labels={L} locale={locale} onEnded={() => { setOpen(null); setNotice(L.ended); }} />}
      </Drawer>
    </div>
  );
}

const can = (scopes: string[], L: Labels) => SCOPES.filter((s) => scopes.includes(s)).map((s) => L.scopes[s].name).join("، ");
const stamp = (iso: string, locale: Locale) => new Intl.DateTimeFormat(dateLocale[locale], { dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));
function last(a: ExternalApp, L: Labels, locale: Locale) {
  const read = a.reads.find((r) => r.tool !== "propose" && r.outcome !== "scope");
  const sent = a.reads.find((r) => r.tool === "propose" && r.outcome === "ok");
  const said = [read && `${L.lastRead} ${stamp(read.at, locale)}`, sent && `${L.lastSent} ${stamp(sent.at, locale)}`].filter(Boolean);
  return said.length ? said.join(" · ") : a.lastUsed ? `${L.lastUsed} ${stamp(a.lastUsed, locale)}` : L.neverUsed;
}

function Copy({ text, label, done }: { text: string; label: string; done: string }) {
  const [ok, setOk] = useState(false);
  return <Button variant="line" onClick={() => void navigator.clipboard.writeText(text).then(() => setOk(true), () => setOk(false))}><span aria-live="polite">{ok ? done : label}</span></Button>;
}

/** Connecting starts at the assistant: neither offers a way to be added from another site. */
function Connect({ tool, address, local, labels: L }: { tool: Known; address: string | null; local: boolean; labels: Labels }) {
  const T = TOOLS[tool];
  if (!address) return <div className="st-sheet"><p className="field-error">{L.noAddress}</p></div>;
  return (
    <div className="st-sheet">
      {local && <p className="field-hint">{L.howLocal}</p>}
      <p>{L.perTool[tool].note}</p>
      <ol className="ext-steps">
        <li><p>{L.stepCopy}</p><code className="latin ext-address" dir="ltr">{address}</code><Copy text={address} label={L.copy} done={L.copied} /></li>
        <li><p>{L.perTool[tool].add}</p><a className="btn btn-solid" href={T.add} target="_blank" rel="noopener noreferrer">{L.openPage} <bdi className="latin">{T.name}</bdi></a></li>
        <li><p>{L.stepAllow}</p></li>
        <li><Habits tool={tool} labels={L} /></li>
      </ol>
    </div>
  );
}

/** Words the owner gives the assistant once, so that it searches and suggests without being asked each time. */
function Habits({ tool, labels: L }: { tool: Known; labels: Labels }) {
  return (
    <>
      <p>{L.perTool[tool].habits}</p>
      <Copy text={L.habits} label={L.copyHabits} done={L.copied} />
      <details className="fold"><summary>{L.showHabits}</summary><p className="ext-habits">{L.habits}</p></details>
    </>
  );
}

function App({ app: a, labels: L, locale, onEnded }: { app: ExternalApp; labels: Labels; locale: Locale; onEnded: () => void }) {
  const confirm = useRef<HTMLDialogElement>(null);
  const [wait, start] = useTransition();
  const [text, setText] = useState("");
  const tool = (Object.keys(TOOLS) as Known[]).find((k) => TOOLS[k].host === a.host);
  const reads = a.scopes.includes("knowledge:read");
  const set = (scope: string, on: boolean) => start(async () => {
    const r = await scopesAction(a.id, SCOPES.filter((s) => (s === scope ? on : a.scopes.includes(s)))).catch(() => ({ ok: false }));
    setText(r.ok ? L.permsSaved : L.failed);
  });
  const end = () => start(async () => {
    const r = await endAccessAction(a.id).catch(() => ({ ok: false }));
    confirm.current?.close();
    if (r.ok) onEnded();
    else setText(L.failed);
  });
  return (
    <div className="st-sheet">
      <p><bdi className="latin">{a.host}</bdi> · <span suppressHydrationWarning>{L.expires} {new Intl.DateTimeFormat(dateLocale[locale], { dateStyle: "medium" }).format(new Date(a.expires))}</span></p>
      <fieldset className="st-choices">
        <legend className="label">{L.permsTitle}</legend>
        {SCOPES.map((s) => {
          const on = a.scopes.includes(s);
          // The last permission is not taken away here: that is what ending access is for.
          const locked = (on && SCOPES.every((x) => x === s || !a.scopes.includes(x) || (s === "knowledge:read" && x !== "knowledge:propose"))) || (!reads && (s === "evidence:read" || s === "history:read"));
          return (
            <label key={s} className="st-choice">
              <input type="checkbox" checked={on} disabled={wait || locked} onChange={(e) => set(s, e.target.checked)} />
              <span>{L.scopes[s].name}<span className="field-hint">{L.scopes[s].hint}</span></span>
            </label>
          );
        })}
      </fieldset>
      <p role="status" aria-live="polite" className="st-notice">{text}</p>
      {tool && <section><h3 className="label">{L.habitsTitle}</h3><Habits tool={tool} labels={L} /></section>}
      <section><h3 className="label">{L.logTitle}</h3><Log reads={a.reads} labels={L} locale={locale} /></section>
      <div className="st-actions"><Button variant="line" disabled={wait} onClick={() => confirm.current?.showModal()}>{L.end}</Button></div>
      <dialog ref={confirm} className="confirm" aria-labelledby={`ext-end-${a.id}`}>
        <div className="confirm-body">
          <h2 id={`ext-end-${a.id}`} className="display display-sm">{L.endTitle}</h2>
          <p>{L.endText}</p>
          <div className="confirm-actions">
            <Button variant="quiet" onClick={() => confirm.current?.close()}>{L.cancel}</Button>
            <Button variant="solid" disabled={wait} onClick={end}>{wait ? L.working : L.end}</Button>
          </div>
        </div>
      </dialog>
    </div>
  );
}

function Log({ reads, labels: L, locale }: { reads: AppRead[]; labels: Labels; locale: Locale }) {
  if (!reads.length) return <p className="field-hint">{L.logNone}</p>;
  return (
    <>
      <ul className="st-log">
        {reads.map((r) => (
          <li key={r.id}>
            <time className="label" dateTime={r.at} suppressHydrationWarning>{stamp(r.at, locale)}</time>
            <span>
              {L.tools[r.tool]}{r.outcome !== "ok" && ` · ${L.outcomes[r.outcome]}`}
              {r.tool === "propose" && r.outcome === "ok" && ` · ${fmt(L.sentCount, { n: r.sent, kept: r.kept }, locale)}`}
              {r.items.length > 0 && <span className="ext-read">{r.items.map((i) => <Link key={i.id} className="mem-link" href={`/${locale}/memories/${i.id}`}>{i.title}</Link>)}</span>}
            </span>
          </li>
        ))}
      </ul>
      <p className="field-hint">{L.logNote}</p>
    </>
  );
}

function Chooser({ data, labels: L, kinds, locale, onSaved }: { data: External; labels: Labels; kinds: Record<MemoryKind, string>; locale: Locale; onSaved: () => void }) {
  const [picked, setPicked] = useState(() => new Set(data.items.filter((i) => i.shared).map((i) => i.id)));
  const [find, setFind] = useState("");
  const [failed, setFailed] = useState(false);
  const [wait, start] = useTransition();
  const seen = data.items.filter((i) => !find.trim() || i.title.toLowerCase().includes(find.trim().toLowerCase()) || kinds[i.kind].includes(find.trim()));
  const set = (ids: string[], on: boolean) => setPicked((p) => { const n = new Set(p); for (const id of ids) if (on) n.add(id); else n.delete(id); return n; });
  const save = () => start(async () => {
    const share = data.items.filter((i) => !i.shared && picked.has(i.id)).map((i) => i.id);
    const close = data.items.filter((i) => i.shared && !picked.has(i.id)).map((i) => i.id);
    const r = await shareAction(share, close).catch(() => ({ ok: false }));
    if (r.ok) onSaved();
    else setFailed(true);
  });
  return (
    <div className="st-sheet">
      <p>{L.chooseText}</p>
      {data.privateCount > 0 && <p className="field-hint">{fmt(L.privateNote, { n: data.privateCount }, locale)}</p>}
      {data.items.length === 0 ? <p>{L.empty}</p> : (
        <>
          <TextField id="ext-find" label={L.find} type="search" value={find} onChange={(e) => setFind(e.target.value)} />
          <div className="st-actions">
            <Button variant="quiet" disabled={wait || !seen.length} onClick={() => set(seen.map((i) => i.id), true)}>{L.all}</Button>
            <Button variant="quiet" disabled={wait || !seen.length} onClick={() => set(seen.map((i) => i.id), false)}>{L.none}</Button>
          </div>
          <fieldset className="st-choices">
            <legend className="field-hint">{fmt(L.pickedCount, { n: picked.size, all: data.items.length }, locale)}</legend>
            {seen.length === 0 && <p>{L.noMatch}</p>}
            {seen.map((i) => (
              <label key={i.id} className="st-choice">
                <input type="checkbox" checked={picked.has(i.id)} disabled={wait} onChange={(e) => set([i.id], e.target.checked)} />
                <span><bdi>{i.title}</bdi><span className="field-hint">{kinds[i.kind]}</span></span>
              </label>
            ))}
          </fieldset>
          {failed && <p className="field-error" role="alert">{L.failed}</p>}
          <div className="st-actions ext-save"><Button variant="solid" disabled={wait} onClick={save}>{wait ? L.working : L.save}</Button></div>
        </>
      )}
    </div>
  );
}

"use client";

import Link from "next/link";
import { useState } from "react";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import { importPackAction, type ImportPackResult } from "@/lib/import/actions";
import { PACK_LIMITS, parsePack, summarize, type Pack, type PackIssue } from "@/lib/import/knowledge-pack";
import type { Locale } from "@/lib/i18n/config";
import { fmt, fmtDay, labelOf, type InboxLabels } from "./format";

/**
 * Knowledge pack import. The file is parsed and validated in the browser and shown in full
 * before anything is saved; the server validates it again on import. No model is called anywhere.
 */

const SHOWN = 120;
type State =
  | { kind: "idle" | "reading" | "importing" }
  | { kind: "ready"; pack: Pack; json: string; warnings: PackIssue[] }
  | { kind: "invalid"; errors: PackIssue[] }
  | { kind: "error"; text: string }
  | { kind: "done"; result: Extract<ImportPackResult, { ok: true }> };

export function KnowledgePackImport({ locale, labels }: { locale: Locale; labels: InboxLabels }) {
  const L = labels.pack;
  const [state, setState] = useState<State>({ kind: "idle" });
  const [ready, setReady] = useState<Extract<State, { kind: "ready" }> | null>(null);

  async function onFile(file: File | null) {
    setReady(null);
    if (!file) return setState({ kind: "idle" });
    if (file.size > PACK_LIMITS.jsonChars * 4) return setState({ kind: "error", text: L.errors.too_large });
    setState({ kind: "reading" });
    let json: string;
    try {
      json = await file.text();
    } catch {
      return setState({ kind: "error", text: L.errors.read });
    }
    const r = parsePack(json);
    if (!r.ok) {
      const only = r.errors.length === 1 ? r.errors[0].message : "";
      if (only === "not_json" || only === "too_large") return setState({ kind: "error", text: L.errors[only] });
      return setState({ kind: "invalid", errors: r.errors });
    }
    const next = { kind: "ready" as const, pack: r.pack, json, warnings: r.warnings };
    setReady(next);
    setState(next);
  }

  async function runImport() {
    if (!ready) return;
    setState({ kind: "importing" });
    let res: ImportPackResult;
    try {
      res = await importPackAction(ready.json);
    } catch {
      return setState({ kind: "error", text: L.errors.failed });
    }
    if (res.ok) return setState({ kind: "done", result: res });
    if (res.error === "invalid") return setState({ kind: "invalid", errors: res.errors });
    setState({ kind: "error", text: L.errors[res.error] });
  }

  const busy = state.kind === "importing" || state.kind === "reading";
  const pack = ready?.pack;
  const s = pack ? summarize(pack) : null;
  const titleOf = new Map(pack?.items.map((i) => [i.ref, i.title]) ?? []);

  return (
    <details className="ibx-import">
      <summary>
        <span className="ibx-import-title">{L.label}</span>
        <span className="label latin" lang="en">
          Knowledge pack
        </span>
      </summary>
      <div className="ibx-import-body">
        <p className="field-hint">{L.intro}</p>
        <label className="ibx-drop" data-disabled={busy || undefined}>
          <Icon name="upload" />
          <span>
            <span className="ibx-drop-label">{L.fileLabel}</span>
            <span className="field-hint">{fmt(L.fileHint, { n: Math.round(PACK_LIMITS.jsonChars / 1000) }, locale)}</span>
          </span>
          <input
            type="file"
            accept=".json,application/json"
            className="sr-only"
            disabled={busy}
            onChange={(e) => void onFile(e.target.files?.[0] ?? null)}
          />
        </label>

        <p className="ibx-import-status" role="status" aria-live="polite">
          {state.kind === "reading" && L.reading}
          {state.kind === "importing" && L.importing}
          {state.kind === "done" &&
            `${fmt(
              L.result,
              {
                created: state.result.created,
                versions: state.result.versions,
                already: state.result.alreadyThere,
                links: state.result.links,
                conflicts: state.result.conflicts,
                conflictsExisting: state.result.conflictsExisting,
                proposals: state.result.proposals,
                failed: state.result.failed,
              },
              locale,
            )}${state.result.partial ? ` ${L.partial}` : ""}`}
        </p>
        {state.kind === "done" && state.result.batchId && state.result.proposals > 0 && (
          <Link href={`/${locale}/inbox?batch=${state.result.batchId}`} className="btn btn-line">
            {L.openBatch}
          </Link>
        )}
        {state.kind === "error" && (
          <p className="field-error" role="alert">
            {state.text}
          </p>
        )}
        {state.kind === "invalid" && (
          <div className="field-error" role="alert">
            <p>{L.invalid}</p>
            <ul className="ibx-pack-errors">
              {state.errors.slice(0, 10).map((e, i) => (
                <li key={i} dir="ltr" lang="en">
                  <code>{e.path}</code> — {e.message}
                </li>
              ))}
            </ul>
          </div>
        )}

        {pack && s && state.kind !== "done" && (
          <section className="ibx-import-preview ibx-pack" aria-label={pack.title}>
            <p className="ibx-pack-title">
              <bdi>{pack.title}</bdi>
            </p>
            <p className="label">
              {fmt(
                L.summary,
                { direct: s.direct, versions: s.versions, review: s.review, links: s.links.direct + s.links.proposal, tensions: pack.tensions.length },
                locale,
              )}
            </p>
            {pack.status === "draft" && <p className="field-hint">{L.draft}</p>}
            {s.inferences > 0 && <p className="field-hint">{fmt(L.inferences, { n: s.inferences }, locale)}</p>}
            {pack.masked > 0 && <p className="field-hint">{fmt(L.masked, { n: pack.masked }, locale)}</p>}
            {pack.sensitive.length > 0 && (
              <p className="label ibx-import-sensitive">
                {fmt(L.sensitive, { kinds: pack.sensitive.map((k) => labels.chatgpt.sensitiveKinds[k]).join("، ") }, locale)}
              </p>
            )}

            <p className="label">{L.itemsLabel}</p>
            <ul className="ibx-import-list ibx-pack-list">
              {pack.items.slice(0, SHOWN).map((it) => (
                <li key={it.ref} data-review={!it.direct || undefined}>
                  <span>
                    <bdi className="ibx-import-name">{it.title}</bdi>
                    <span className="field-hint">
                      {labelOf(labels.kinds, it.kind)} · {labelOf(labels.epistemic, it.epistemic)} ·{" "}
                      {it.from ? fmt(L.since, { d: fmtDay(it.from, locale) }, locale) : "—"}
                      {it.history.length > 0 && <> · {fmt(L.history, { n: it.history.length }, locale)}</>}
                    </span>
                    <span className="ibx-pack-content" dir="auto">
                      {it.content.length > 280 ? `${it.content.slice(0, 280)}…` : it.content}
                    </span>
                  </span>
                  <span className="label">{it.direct ? L.direct : L.review}</span>
                </li>
              ))}
            </ul>
            {pack.items.length > SHOWN && <p className="field-hint">{fmt(L.shown, { n: SHOWN, total: pack.items.length }, locale)}</p>}

            {pack.links.length > 0 && (
              <>
                <p className="label">{L.relationsLabel}</p>
                <ul className="ibx-pack-rel">
                  {pack.links.slice(0, SHOWN).map((l, i) => (
                    <li key={i}>
                      <bdi>{titleOf.get(l.from)}</bdi> — {labelOf(labels.relations, l.relation)} — <bdi>{titleOf.get(l.to)}</bdi>
                      {l.inferred && <span className="label"> · {L.inferred}</span>}
                      {l.mode === "proposal" && <span className="label"> · {L.review}</span>}
                    </li>
                  ))}
                </ul>
              </>
            )}
            {pack.tensions.length > 0 && (
              <>
                <p className="label">{L.tensionsLabel}</p>
                <ul className="ibx-pack-rel">
                  {pack.tensions.map((t, i) => (
                    <li key={i}>
                      <bdi>{titleOf.get(t.a)}</bdi> ↔ <bdi>{titleOf.get(t.b)}</bdi>
                      {t.mode === "deferred" && <span className="label"> · {L.deferred}</span>}
                      <span className="field-hint" dir="auto">
                        {" "}
                        {t.explanation}
                      </span>
                    </li>
                  ))}
                </ul>
              </>
            )}
            {ready.warnings.length > 0 && (
              <details>
                <summary className="label">{L.warnings}</summary>
                <ul className="ibx-pack-errors" dir="ltr" lang="en">
                  {ready.warnings.map((w, i) => (
                    <li key={i}>
                      <code>{w.path}</code> — {w.message}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </section>
        )}

        {pack && state.kind !== "done" && (
          <div className="ibx-submit">
            <Button variant="solid" disabled={busy} onClick={() => void runImport()}>
              {L.start}
            </Button>
            <p className="field-hint">{L.note}</p>
          </div>
        )}
      </div>
    </details>
  );
}

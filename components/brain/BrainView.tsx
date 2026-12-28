"use client";

import { useCallback, useMemo, useState, useSyncExternalStore, type ReactNode } from "react";
import { Drawer } from "@/components/ui/Drawer";
import { Icon } from "@/components/ui/Icon";
import { CLASSIFICATIONS, filterGraph, graphCounts } from "@/lib/graph/model";
import type { Locale } from "@/lib/i18n/config";
import { BrainInspector } from "./BrainInspector";
import { BrainMap } from "./BrainMap";
import { labelOf, type BrainLabels, type BrainModel } from "./types";

// Below this width the inspector opens as a drawer (native <dialog>) instead of a side panel.
const NARROW = "(max-width: 1100px)";
function subscribeNarrow(cb: () => void) {
  const m = window.matchMedia(NARROW);
  m.addEventListener("change", cb);
  return () => m.removeEventListener("change", cb);
}

/**
 * The Living Brain screen: the map fills the stage; filters, time travel and the index live in one
 * panel that opens on demand; the inspector appears beside the map only once something is chosen.
 */
export function BrainView({
  model,
  locale,
  labels: L,
  editable,
  evidenceSys,
  initialSelected,
  timeForm,
  timeStatus,
}: {
  model: BrainModel;
  locale: Locale;
  labels: BrainLabels;
  editable: boolean;
  evidenceSys: string | undefined;
  initialSelected: string | null;
  /** Time-travel form (server-rendered), shown in the panel. */
  timeForm: ReactNode;
  /** Which moment the map shows; always visible on the stage. */
  timeStatus: { text: string; past: boolean };
}) {
  const [selected, setSelected] = useState<string | null>(initialSelected);
  const [panel, setPanel] = useState(false);
  const [hiddenKinds, setHiddenKinds] = useState<ReadonlySet<string>>(() => new Set());
  const [hiddenClasses, setHiddenClasses] = useState<ReadonlySet<string>>(() => new Set());
  const narrow = useSyncExternalStore(subscribeNarrow, () => window.matchMedia(NARROW).matches, () => false);

  const byId = useMemo(() => new Map(model.nodes.map((n) => [n.id, n])), [model.nodes]);
  const counts = useMemo(() => graphCounts(model), [model]);
  const visible = useMemo(() => filterGraph(model, hiddenKinds, hiddenClasses), [model, hiddenKinds, hiddenClasses]);
  // After a refresh (link added/retracted) the selected memory may no longer be visible.
  const node = selected ? (byId.get(selected) ?? null) : null;
  const select = useCallback((id: string | null) => setSelected(id), []);
  const hidden = hiddenKinds.size + hiddenClasses.size;

  const toggle = (set: ReadonlySet<string>, value: string) => {
    const next = new Set(set);
    if (next.has(value)) next.delete(value);
    else next.add(value);
    return next;
  };
  const kinds = Object.keys(counts.kinds).sort((a, b) => labelOf(L.kind, a).localeCompare(labelOf(L.kind, b), locale));
  const index = [...visible.nodes].sort((a, b) => a.title.localeCompare(b.title, locale));

  const inspector = node && (
    <BrainInspector
      key={node.id}
      node={node}
      model={model}
      byId={byId}
      locale={locale}
      labels={L}
      editable={editable}
      evidenceSys={evidenceSys}
      onSelect={select}
      inDrawer={narrow}
    />
  );

  return (
    <div className="brain" data-open={node && !narrow ? "1" : "0"}>
      <div className="brain-main">
        <div className="brain-stage">
          <BrainMap
            nodes={visible.nodes}
            edges={visible.edges}
            width={model.width}
            height={model.height}
            selected={node?.id ?? null}
            onSelect={select}
            mirror={locale === "ar"}
            labels={L}
          />
          <div className="brain-tools">
            <button type="button" className="btn btn-line brain-panel-btn" aria-haspopup="dialog" onClick={() => setPanel(true)} data-overlay="">
              <Icon name="filter" />
              {L.map.panel}
              {hidden > 0 && <span className="brain-count">{L.map.hidden.replace("{n}", String(hidden))}</span>}
            </button>
            <p className="brain-when" role="status" data-past={timeStatus.past ? "1" : "0"} data-overlay="">
              {timeStatus.text}
            </p>
          </div>
          <ul className="brain-legend" aria-label={L.legend} data-overlay="">
            {(["user", "extracted", "inferred"] as const).map((c) => (
              <li key={c}>
                <svg viewBox="0 0 28 8" aria-hidden="true">
                  <line x1="1" y1="4" x2="27" y2="4" className="brain-edge" data-c={c} />
                </svg>
                {L.classification[c]}
              </li>
            ))}
            <li>
              <svg viewBox="0 0 28 8" aria-hidden="true">
                <line x1="1" y1="4" x2="27" y2="4" className="brain-edge" data-rel="contradicts" />
              </svg>
              {labelOf(L.relation, "contradicts")}
            </li>
          </ul>
          {visible.nodes.length === 0 && <p className="brain-filtered field-hint">{L.filteredEmpty}</p>}
        </div>
        {!narrow && inspector && (
          <aside className="brain-inspector" aria-label={L.inspector}>
            {inspector}
          </aside>
        )}
      </div>

      <Drawer open={panel} onClose={() => setPanel(false)} title={L.map.panel} closeLabel={L.close} side="start">
        <div className="brain-panel">
          {timeForm}
          <div className="brain-filters" role="group" aria-label={L.filters}>
            <fieldset>
              <legend className="label">{L.filterKinds}</legend>
              <div className="brain-chips">
                {kinds.map((k) => (
                  <label key={k} className="brain-chip">
                    <input type="checkbox" checked={!hiddenKinds.has(k)} onChange={() => setHiddenKinds((s) => toggle(s, k))} />
                    <span className="brain-swatch" data-kind={k} aria-hidden="true" />
                    <span>{labelOf(L.kind, k)}</span>
                    <span className="brain-count latin">{counts.kinds[k]}</span>
                  </label>
                ))}
              </div>
            </fieldset>
            <fieldset>
              <legend className="label">{L.filterClasses}</legend>
              <div className="brain-chips">
                {CLASSIFICATIONS.map((c) => (
                  <label key={c} className="brain-chip">
                    <input type="checkbox" checked={!hiddenClasses.has(c)} onChange={() => setHiddenClasses((s) => toggle(s, c))} />
                    <svg viewBox="0 0 28 8" className="brain-chip-line" aria-hidden="true">
                      <line x1="1" y1="4" x2="27" y2="4" className="brain-edge" data-c={c} />
                    </svg>
                    <span>{L.classification[c]}</span>
                    <span className="brain-count latin">{counts.classes[c]}</span>
                  </label>
                ))}
              </div>
            </fieldset>
          </div>
          {model.total > model.nodes.length && (
            <p className="field-hint brain-capped">
              {L.capped.replace("{shown}", String(model.nodes.length)).replace("{total}", String(model.total))}
            </p>
          )}
          <details className="brain-index">
            <summary className="label">
              {L.map.index} <span className="latin">({index.length})</span>
            </summary>
            {index.length === 0 ? (
              <p className="field-hint">{L.filteredEmpty}</p>
            ) : (
              <ul className="brain-list">
                {index.map((n) => (
                  <li key={n.id}>
                    <button
                      type="button"
                      onClick={() => {
                        select(n.id);
                        setPanel(false);
                      }}
                      aria-pressed={selected === n.id}
                    >
                      <span className="brain-swatch" data-kind={n.kind} aria-hidden="true" />
                      <span className="brain-list-title" dir="auto">
                        {n.title}
                      </span>
                      <span className="label">{labelOf(L.kind, n.kind)}</span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </details>
        </div>
      </Drawer>

      {narrow && (
        <Drawer open={!!node} onClose={() => select(null)} title={L.inspector} closeLabel={L.close}>
          {inspector}
        </Drawer>
      )}
    </div>
  );
}

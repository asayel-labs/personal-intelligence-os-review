"use client";

import { useState, type CSSProperties } from "react";
import { BrainGraph } from "@/components/brain/BrainGraph";
import { labelOf, type BrainLabels, type BrainModel } from "@/components/brain/types";
import { fmt } from "@/components/inbox/format";
import { Button } from "@/components/ui/Button";
import { Icon } from "@/components/ui/Icon";
import type { RevealPlan } from "@/lib/onboarding/reveal";
import type { Locale } from "@/lib/i18n/config";
import { StepControls } from "./StepControls";
import type { OnboardingLabels } from "./types";

const pad = (n: number) => String(n).padStart(2, "0");
const at = (n: number) => ({ "--reveal": n }) as CSSProperties;

/**
 * Step 5: the Living Brain graph (server-computed layout, components/brain/BrainGraph) with what
 * was recorded since onboarding began appearing one item at a time, in the order it was recorded
 * (approval order), every edge labelled with its relation and reason. The same order is written
 * out beside the graph, so nothing depends on seeing the animation. Reduced motion: final layout.
 */
export function BrainStep({
  locale,
  labels: O,
  brain: B,
  model,
  plan,
}: {
  locale: Locale;
  labels: OnboardingLabels;
  brain: BrainLabels;
  model: BrainModel;
  plan: RevealPlan;
}) {
  const W = O.brain;
  const [selected, setSelected] = useState<string | null>(null);
  const [run, setRun] = useState(0);
  const byId = new Map(model.nodes.map((n) => [n.id, n]));
  const fresh = plan.order.map((id) => byId.get(id)).filter((n): n is NonNullable<typeof n> => Boolean(n));
  const older = model.nodes.length - fresh.length;
  const edges = [...model.edges].sort((a, b) => (plan.edges[a.id] ?? 0) - (plan.edges[b.id] ?? 0));
  const title = (id: string) => byId.get(id)?.title ?? "";

  return (
    <div className="onb-body">
      <div className="brain onb-brain" key={run} style={{ "--steps": Math.max(plan.steps, 1) } as CSSProperties}>
        <div className="brain-stage onb-brain-stage">
          <BrainGraph
            nodes={model.nodes}
            edges={model.edges}
            width={model.width}
            height={model.height}
            selected={selected}
            onSelect={setSelected}
            mirror={locale === "ar"}
            labels={B}
            reveal={{ nodes: plan.nodes, edges: plan.edges, newest: plan.order.at(-1) ?? null }}
            showReasons
          />
        </div>

        <aside className="onb-story" aria-labelledby="onb-story-h">
          <h2 id="onb-story-h" className="label">
            {W.order}
          </h2>
          {fresh.length === 0 ? (
            <p className="field-hint">{W.noneNew}</p>
          ) : (
            <ol className="onb-story-list">
              {fresh.map((n, i) => (
                <li key={n.id} className="onb-story-item" data-reveal={i + 1} style={at(i + 1)}>
                  <span className="index latin" aria-hidden="true">
                    {pad(i + 1)}
                  </span>
                  <span className="brain-swatch" data-kind={n.kind} aria-hidden="true" />
                  <bdi className="onb-story-title">{n.title}</bdi>
                  <span className="label">{labelOf(B.kind, n.kind)}</span>
                </li>
              ))}
            </ol>
          )}
          {older > 0 && fresh.length > 0 && <p className="field-hint">{fmt(W.older, { n: older }, locale)}</p>}

          <h2 className="label onb-story-sub">{W.links}</h2>
          {edges.length === 0 ? (
            <p className="field-hint">{W.noLinks}</p>
          ) : (
            <ul className="onb-story-list">
              {edges.map((e) => (
                <li key={e.id} className="onb-story-link" data-reveal={plan.edges[e.id] ?? 0} style={at(plan.edges[e.id] ?? 0)}>
                  <p className="onb-story-ends">
                    <bdi>{title(e.from)}</bdi> <span className="label">{labelOf(B.relation, e.relation)}</span> <bdi>{title(e.to)}</bdi>
                  </p>
                  {e.reason && (
                    <p className="onb-story-reason" dir="auto">
                      {e.reason}
                    </p>
                  )}
                </li>
              ))}
            </ul>
          )}
          {plan.steps > 0 && (
            <Button id="onb-replay" variant="quiet" className="onb-replay" onClick={() => setRun((r) => r + 1)}>
              <Icon name="spark" />
              {W.replay}
            </Button>
          )}
        </aside>
      </div>
      <StepControls step="brain" locale={locale} labels={O} continueLabel={O.actions.finish} />
    </div>
  );
}

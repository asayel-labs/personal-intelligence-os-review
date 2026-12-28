/**
 * "Watch the brain form" (onboarding step 5): the order in which graph items appear. Pure.
 * Loadable by Node's type stripping.
 *
 * Memories recorded since onboarding started appear one by one in the order they were recorded
 * (approval order for approved proposals, creation order for goals and projects); everything older
 * is there from the start (order 0). An edge appears with the later of its two endpoints.
 */
export type RevealPlan = {
  /** node id → reveal position (0 = shown immediately, 1… = one at a time). */
  nodes: Record<string, number>;
  edges: Record<string, number>;
  /** Number of reveal positions (0 when nothing is new). */
  steps: number;
  /** New node ids in reveal order. */
  order: string[];
};

export function revealPlan(
  nodes: readonly { id: string }[],
  edges: readonly { id: string; from: string; to: string }[],
  recordedAt: ReadonlyMap<string, string>,
  since: string | null,
): RevealPlan {
  // No start instant (or an unreadable one) → nothing counts as new: the graph is shown as it is.
  const sinceMs = since ? Date.parse(since) : Number.POSITIVE_INFINITY;
  const fresh = nodes
    .map((n) => ({ id: n.id, at: Date.parse(recordedAt.get(n.id) ?? "") }))
    .filter((n) => Number.isFinite(n.at) && n.at >= sinceMs)
    .sort((a, b) => a.at - b.at || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const nodeOrder: Record<string, number> = {};
  for (const n of nodes) nodeOrder[n.id] = 0;
  fresh.forEach((n, i) => {
    nodeOrder[n.id] = i + 1;
  });
  const edgeOrder: Record<string, number> = {};
  for (const e of edges) {
    if (!(e.from in nodeOrder) || !(e.to in nodeOrder)) continue;
    edgeOrder[e.id] = Math.max(nodeOrder[e.from], nodeOrder[e.to]);
  }
  return { nodes: nodeOrder, edges: edgeOrder, steps: fresh.length, order: fresh.map((n) => n.id) };
}

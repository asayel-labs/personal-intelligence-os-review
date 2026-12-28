/**
 * Compact graph model for the Living Brain, built from the temporal reads `knowledge_at` and
 * `links_at` (both already filtered by as-of at the SQL level). Pure: no I/O, no DOM.
 * Loadable by Node's type stripping (relative imports with .ts, type-only imports erased).
 */
import { layoutGraph, MAX_NODES, type LayoutOptions } from "./layout.ts";
import { anchorOf, regionOf, type RegionId } from "./regions.ts";

export const CLASSIFICATIONS = ["user", "extracted", "inferred"] as const;
export type Classification = (typeof CLASSIFICATIONS)[number];

/** The fields of a knowledge_at row the graph needs. */
export type KnowledgeInput = {
  memory_id: string;
  kind: string;
  version_id: string;
  version_no: number;
  title: string;
  content: string;
  epistemic_status: string;
  valid_from: string;
  valid_to: string | null;
  sys_from: string;
};
/** The fields of a links_at row the graph needs. */
export type LinkInput = {
  link_id: string;
  from_memory_id: string;
  to_memory_id: string;
  relation_type: string;
  reason: string;
  classification: string;
  origin: string;
  valid_from: string;
  valid_to: string | null;
};

export type GraphNode = {
  id: string;
  kind: string;
  title: string;
  versionId: string;
  versionNo: number;
  epistemic: string;
  /** Content excerpt for the inspector; the full text lives on the memory page. */
  excerpt: string;
  truncated: boolean;
  validFrom: string;
  validTo: string | null;
  recordedAt: string;
  degree: number;
  /** Region of the brain this kind of knowledge lives in (lib/graph/regions). */
  region: RegionId;
  x: number;
  y: number;
};
export type GraphEdge = {
  id: string;
  from: string;
  to: string;
  relation: string;
  reason: string;
  classification: Classification;
  origin: string;
  validFrom: string;
  validTo: string | null;
};
export type GraphModel = {
  nodes: GraphNode[];
  edges: GraphEdge[];
  /** Memories visible at the as-of point before any cap was applied. */
  total: number;
  width: number;
  height: number;
};

export const EXCERPT_MAX = 1200;

/** Cuts long content at a word boundary near `max` characters. */
export function excerpt(text: string, max = EXCERPT_MAX): { text: string; truncated: boolean } {
  const t = text.trim();
  if (t.length <= max) return { text: t, truncated: false };
  const cut = t.slice(0, max);
  const space = cut.lastIndexOf(" ");
  return { text: `${(space > max * 0.6 ? cut.slice(0, space) : cut).trimEnd()}…`, truncated: true };
}

const asClassification = (c: string): Classification => ((CLASSIFICATIONS as readonly string[]).includes(c) ? (c as Classification) : "inferred");

export function buildGraph(
  knowledge: readonly KnowledgeInput[],
  links: readonly LinkInput[],
  opts: { max?: number; layout?: LayoutOptions; regions?: boolean } = {},
): GraphModel {
  const max = Math.min(Math.max(1, Math.floor(opts.max ?? MAX_NODES)), MAX_NODES);
  // One row per memory at a single (sys, valid) point is guaranteed by the database; stay defensive anyway.
  const byId = new Map<string, KnowledgeInput>();
  for (const k of knowledge) if (!byId.has(k.memory_id)) byId.set(k.memory_id, k);
  const total = byId.size;

  const edgesIn = new Map<string, LinkInput>();
  for (const l of links) {
    if (l.from_memory_id === l.to_memory_id || !byId.has(l.from_memory_id) || !byId.has(l.to_memory_id)) continue;
    if (!edgesIn.has(l.link_id)) edgesIn.set(l.link_id, l);
  }
  const degree = new Map<string, number>();
  for (const l of edgesIn.values()) {
    degree.set(l.from_memory_id, (degree.get(l.from_memory_id) ?? 0) + 1);
    degree.set(l.to_memory_id, (degree.get(l.to_memory_id) ?? 0) + 1);
  }

  // Over the cap: keep the most connected, then the most recently recorded (ties by id → deterministic).
  let kept = [...byId.values()];
  if (kept.length > max) {
    kept = kept
      .sort(
        (a, b) =>
          (degree.get(b.memory_id) ?? 0) - (degree.get(a.memory_id) ?? 0) ||
          (a.sys_from < b.sys_from ? 1 : a.sys_from > b.sys_from ? -1 : 0) ||
          (a.memory_id < b.memory_id ? -1 : 1),
      )
      .slice(0, max);
  }
  const keep = new Set(kept.map((k) => k.memory_id));
  const edges: GraphEdge[] = [...edgesIn.values()]
    .filter((l) => keep.has(l.from_memory_id) && keep.has(l.to_memory_id))
    .map((l) => ({
      id: l.link_id,
      from: l.from_memory_id,
      to: l.to_memory_id,
      relation: l.relation_type,
      reason: l.reason,
      classification: asClassification(l.classification),
      origin: l.origin,
      validFrom: l.valid_from,
      validTo: l.valid_to,
    }))
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  const keptDegree = new Map<string, number>();
  for (const e of edges) {
    keptDegree.set(e.from, (keptDegree.get(e.from) ?? 0) + 1);
    keptDegree.set(e.to, (keptDegree.get(e.to) ?? 0) + 1);
  }
  const layout = layoutGraph(
    kept.map((k) => k.memory_id),
    edges.map((e) => ({ source: e.from, target: e.to })),
    opts.regions ? { ...opts.layout, anchors: Object.fromEntries(kept.map((k) => [k.memory_id, anchorOf(k.kind)])) } : opts.layout,
  );
  const nodes: GraphNode[] = kept
    .map((k) => {
      const ex = excerpt(k.content ?? "");
      const p = layout.positions[k.memory_id];
      return {
        id: k.memory_id,
        kind: k.kind,
        title: k.title,
        versionId: k.version_id,
        versionNo: k.version_no,
        epistemic: k.epistemic_status,
        excerpt: ex.text,
        truncated: ex.truncated,
        validFrom: k.valid_from,
        validTo: k.valid_to,
        recordedAt: k.sys_from,
        degree: keptDegree.get(k.memory_id) ?? 0,
        region: regionOf(k.kind),
        x: p.x,
        y: p.y,
      };
    })
    .sort((a, b) => a.title.localeCompare(b.title) || (a.id < b.id ? -1 : 1));
  return { nodes, edges, total, width: layout.width, height: layout.height };
}

/** Counts per kind and per classification, for the filter controls. */
export function graphCounts(model: Pick<GraphModel, "nodes" | "edges">) {
  const kinds: Record<string, number> = {};
  for (const n of model.nodes) kinds[n.kind] = (kinds[n.kind] ?? 0) + 1;
  const classes: Record<Classification, number> = { user: 0, extracted: 0, inferred: 0 };
  for (const e of model.edges) classes[e.classification] += 1;
  return { kinds, classes };
}

/**
 * Applies the kind / classification filters. Hidden kinds hide their nodes and every edge touching
 * them; hidden classifications hide only edges. `null` means "no filter" for that axis.
 */
export function filterGraph<N extends { id: string; kind: string }, E extends { from: string; to: string; classification: string }>(
  model: { nodes: readonly N[]; edges: readonly E[] },
  hiddenKinds: ReadonlySet<string>,
  hiddenClasses: ReadonlySet<string>,
): { nodes: N[]; edges: E[] } {
  const nodes = model.nodes.filter((n) => !hiddenKinds.has(n.kind));
  const ids = new Set(nodes.map((n) => n.id));
  const edges = model.edges.filter((e) => ids.has(e.from) && ids.has(e.to) && !hiddenClasses.has(e.classification));
  return { nodes, edges };
}

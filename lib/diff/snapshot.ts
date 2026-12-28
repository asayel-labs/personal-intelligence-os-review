/**
 * Snapshot diff between two bitemporal points (ARCHITECTURE §3.3). Pure module.
 * Inputs are the rows `knowledge_at` and `links_at` returned at each point — the as-of filtering
 * already happened in SQL. The memory rule mirrors the SQL function `diff_snapshots`: a memory is
 * "changed" when its title or content differs (a valid-period-only change is not a content change).
 */
export type SnapshotMemory = {
  memory_id: string;
  version_id: string;
  version_no: number;
  title: string;
  content: string;
};

export type SnapshotLink = {
  link_id: string;
  from_memory_id: string;
  to_memory_id: string;
  relation_type: string;
  reason: string;
};

export type MemoryDiff<M extends SnapshotMemory> = {
  added: M[];
  removed: M[];
  changed: { before: M; after: M }[];
  unchanged: number;
};

export type LinkDiff<L extends SnapshotLink> = {
  added: L[];
  removed: L[];
  changed: { before: L; after: L }[];
  unchanged: number;
};

const byTitle = (x: { title: string }, y: { title: string }) => x.title.localeCompare(y.title);

export function diffMemories<M extends SnapshotMemory>(a: M[], b: M[]): MemoryDiff<M> {
  const before = new Map(a.map((m) => [m.memory_id, m]));
  const after = new Map(b.map((m) => [m.memory_id, m]));
  const out: MemoryDiff<M> = { added: [], removed: [], changed: [], unchanged: 0 };
  for (const [id, m] of after) {
    const old = before.get(id);
    if (!old) out.added.push(m);
    else if (old.title !== m.title || old.content !== m.content) out.changed.push({ before: old, after: m });
    else out.unchanged++;
  }
  for (const [id, m] of before) if (!after.has(id)) out.removed.push(m);
  out.added.sort(byTitle);
  out.removed.sort(byTitle);
  out.changed.sort((x, y) => byTitle(x.after, y.after));
  return out;
}

/** Links are identified by (from, to, relation): re-recording a link (e.g. ending it) keeps its identity. */
export const linkKey = (l: SnapshotLink) => `${l.from_memory_id}|${l.to_memory_id}|${l.relation_type}`;

export function diffLinks<L extends SnapshotLink>(a: L[], b: L[]): LinkDiff<L> {
  const before = new Map(a.map((l) => [linkKey(l), l]));
  const after = new Map(b.map((l) => [linkKey(l), l]));
  const out: LinkDiff<L> = { added: [], removed: [], changed: [], unchanged: 0 };
  for (const [key, l] of after) {
    const old = before.get(key);
    if (!old) out.added.push(l);
    else if (old.reason !== l.reason) out.changed.push({ before: old, after: l });
    else out.unchanged++;
  }
  for (const [key, l] of before) if (!after.has(key)) out.removed.push(l);
  return out;
}

// Replays an evaluation fixture (eval/sets/v2/*.json) into the analysis input with the database's
// own write semantics (supabase/migrations/*_temporal.sql: create_memory, record_change, create_link):
// a change closes every current version whose valid period overlaps the new one and re-asserts the
// parts outside it as `carry` versions. Pure; used by unit tests and the free evaluation. Its fidelity
// to the real RPCs is checked by scripts/v2/replay-check.mjs on a local database.
import type { ChangeType, EpistemicStatus, KnowledgeOrigin, MemoryKind, RelationType } from "../supabase/types.ts";
import type { EvoInput, EvoLink, EvoMemory, EvoVersion } from "./model.ts";

export type FixtureOp =
  | { at: string; op: "memory"; key: string; kind: MemoryKind; title: string; content: string; valid_from: string; valid_to?: string | null; epistemic?: EpistemicStatus; origin?: KnowledgeOrigin }
  | { at: string; op: "change"; memory: string; type: "update" | "correct" | "retract"; title?: string; content?: string; valid_from: string; valid_to?: string | null; reason?: string; gold?: string; expect?: string }
  | { at: string; op: "conflict"; a: string; b: string; explanation: string }
  | { at: string; op: "link"; key: string; from: string; to: string; relation: RelationType; reason: string; valid_from: string; valid_to?: string | null };

export type Fixture = { now: string; ops: FixtureOp[] };

const iso = (d: string | null | undefined) => (d == null ? null : /^\d{4}-\d{2}-\d{2}$/.test(d) ? `${d}T00:00:00.000Z` : new Date(d).toISOString());
const ms = (t: string) => Date.parse(t);

export type Replayed = EvoInput & {
  /** fixture memory key → memory id, and change op index → the version it wrote. */
  memoryIds: Map<string, string>;
  changeVersion: Map<number, string>;
};

export function replay(fx: Fixture): Replayed {
  const versions: EvoVersion[] = [];
  const memories = new Map<string, EvoMemory>();
  const links: EvoLink[] = [];
  const memoryIds = new Map<string, string>();
  const changeVersion = new Map<number, string>();
  const openConflicts = new Set<string>();
  const current = (key: string) => versions.filter((v) => v.memoryId === `m:${key}` && v.sysTo === null && !v.retracted)
    .sort((x, y) => Date.parse(y.validFrom) - Date.parse(x.validFrom))[0];
  const counter = new Map<string, number>();
  const nextNo = (m: string) => {
    const n = (counter.get(m) ?? 0) + 1;
    counter.set(m, n);
    return n;
  };
  fx.ops.forEach((op, index) => {
    const at = iso(op.at)!;
    if (op.op === "memory") {
      const id = `m:${op.key}`;
      memoryIds.set(op.key, id);
      memories.set(id, { id, kind: op.kind, aiAccess: "allowed", merged: false });
      const no = nextNo(id);
      versions.push({ id: `${op.key}.v${no}`, memoryId: id, versionNo: no, title: op.title, content: op.content, changeType: "create", reason: null,
        supersedesId: null, retracted: false, validFrom: iso(op.valid_from)!, validTo: iso(op.valid_to), sysFrom: at, sysTo: null, redacted: false,
        epistemic: op.epistemic ?? "fact", origin: op.origin ?? "user" });
      return;
    }
    if (op.op === "conflict") {
      const a = current(op.a);
      const b = current(op.b);
      if (!a || !b) throw new Error(`ops[${index}]: conflict needs two current versions`);
      openConflicts.add(a.id).add(b.id);
      return;
    }
    if (op.op === "link") {
      links.push({ from: `m:${op.from}`, to: `m:${op.to}`, relation: op.relation, validFrom: iso(op.valid_from)!, validTo: iso(op.valid_to), sysFrom: at, sysTo: null });
      return;
    }
    const memoryId = memoryIds.get(op.memory);
    if (!memoryId) throw new Error(`ops[${index}]: unknown memory ${op.memory}`);
    const vf = ms(iso(op.valid_from)!);
    const vt = op.valid_to ? ms(iso(op.valid_to)!) : Infinity;
    const retract = op.type === "retract";
    let first: string | null = null;
    const overlapping = versions
      .filter((v) => v.memoryId === memoryId && v.sysTo === null && ms(v.validFrom) < vt && (v.validTo === null || ms(v.validTo) > vf))
      .sort((a, b) => ms(a.validFrom) - ms(b.validFrom));
    for (const r of overlapping) {
      first ??= r.id;
      r.sysTo = at;
      if (ms(r.validFrom) < vf) {
        const no = nextNo(memoryId);
        versions.push({ ...r, id: `${op.memory}.v${no}`, versionNo: no, changeType: "carry", reason: null, supersedesId: r.id, validTo: iso(op.valid_from), sysFrom: at, sysTo: null });
      }
      if (op.valid_to && (r.validTo === null || ms(r.validTo) > vt)) {
        const no = nextNo(memoryId);
        versions.push({ ...r, id: `${op.memory}.v${no}`, versionNo: no, changeType: "carry", reason: null, supersedesId: r.id, validFrom: iso(op.valid_to)!, sysFrom: at, sysTo: null });
      }
    }
    const no = nextNo(memoryId);
    const id = `${op.memory}.v${no}`;
    versions.push({ id, memoryId, versionNo: no, title: retract ? null : op.title ?? null, content: retract ? null : op.content ?? null,
      changeType: op.type as ChangeType, reason: op.reason ?? null, supersedesId: first, retracted: retract, validFrom: iso(op.valid_from)!, validTo: iso(op.valid_to),
      sysFrom: at, sysTo: null, redacted: false, epistemic: overlapping.at(-1)?.epistemic ?? "fact", origin: "user" });
    changeVersion.set(index, id);
  });
  return { versions, memories, links, labelOverrides: new Map(), domainOverrides: new Map(), evidenceCount: new Map(), openConflicts, now: iso(fx.now)!, memoryIds, changeVersion };
}

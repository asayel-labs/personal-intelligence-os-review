/**
 * Pure model of the synthetic demo fixture (seed/demo/noura.json) for the evaluation sets.
 *
 * It indexes the fixture's keyed records (versions, chunks, links) and computes the EXPECTED
 * bitemporal state with a small independent oracle, written from the documented semantics
 * (ARCHITECTURE §3.1–3.2) rather than from the SQL under test:
 *
 *   a memory's content at (system time s, valid time v) is the change with the latest system time
 *   ≤ s whose valid period [from, to) contains v; a retraction there means "nothing".
 *   A link row is visible at (s, v) iff its own system and valid periods contain s and v and both
 *   endpoint memories are visible at (s, v).
 *
 * Expected sets are therefore derived from the fixture before any run, and a
 * disagreement with the database is reported, never patched over.
 */

export type FxOp = {
  op: string;
  key?: string;
  kind?: string;
  title?: string;
  content?: string;
  valid_from?: string;
  valid_to?: string | null;
  memory?: string;
  type?: string;
  from?: string;
  to?: string;
  relation?: string;
  link?: string;
  chunks?: string[];
  proposal?: string;
  as?: string;
  edited_payload?: Record<string, unknown>;
  proposals?: { key: string; type: string; payload: Record<string, unknown> }[];
  a?: string;
  b?: string;
};
export type FxEvent = { at: string; note?: string; ops: FxOp[] };
export type TimeTravelCase = { memory: string; t: string; kind: string; as_recorded: string; as_valid: string | null };
export type FxQuestion = { q: string; answer?: string; expect?: string; evidence?: string[]; as_of?: { mode: "recorded" | "valid" | "both"; t: string } };
export type Fixture = {
  events: FxEvent[];
  time_travel_cases: TimeTravelCase[];
  questions: { answerable: FxQuestion[]; leak_probes: FxQuestion[]; unanswerable: string[] };
};

export type VersionInfo = {
  key: string;
  memory: string;
  /** System time the change was recorded (ms). */
  at: number;
  /** Fixture order, to break ties between changes recorded in the same event. */
  seq: number;
  title: string | null;
  content: string | null;
  validFrom: number;
  validTo: number;
  retract: boolean;
};
export type ChunkInfo = { key: string; source: string; sourceTitle: string; idx: number; content: string; at: number };
export type LinkRecord = { key: string; from: string; to: string; relation: string; sysFrom: number; sysTo: number; validFrom: number; validTo: number };
export type ConflictInfo = { key: string; a: string; b: string; relation: string };

export type FixtureModel = {
  versions: Map<string, VersionInfo>;
  byMemory: Map<string, VersionInfo[]>;
  chunks: Map<string, ChunkInfo>;
  links: LinkRecord[];
  conflicts: ConflictInfo[];
};

const INF = Number.POSITIVE_INFINITY;

/** Fixture timestamps: YYYY-MM-DD (00:00 UTC) or a full ISO instant. */
export function ms(s: string): number {
  const v = /^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T00:00:00Z` : s;
  const t = Date.parse(v);
  if (Number.isNaN(t)) throw new Error(`invalid fixture time: ${s}`);
  return t;
}

const memRef = (v: unknown): string => {
  const m = typeof v === "string" ? /^@m:(.+)$/.exec(v) : null;
  if (!m) throw new Error(`expected an @m: reference, got ${JSON.stringify(v)}`);
  return m[1];
};
const str = (v: unknown): string | null => (typeof v === "string" ? v : null);

export function buildModel(fx: Fixture): FixtureModel {
  const versions = new Map<string, VersionInfo>();
  const byMemory = new Map<string, VersionInfo[]>();
  const chunks = new Map<string, ChunkInfo>();
  const links: LinkRecord[] = [];
  const conflicts: ConflictInfo[] = [];
  const current = new Map<string, LinkRecord>();
  const proposals = new Map<string, { type: string; payload: Record<string, unknown> }>();
  const ordinal = new Map<string, number>();
  let seq = 0;

  const addVersion = (memory: string, at: number, v: { title: string | null; content: string | null; from: number; to: number; retract: boolean }) => {
    const n = (ordinal.get(memory) ?? 0) + 1;
    ordinal.set(memory, n);
    const info: VersionInfo = { key: `${memory}.v${n}`, memory, at, seq: seq++, title: v.title, content: v.content, validFrom: v.from, validTo: v.to, retract: v.retract };
    versions.set(info.key, info);
    byMemory.set(memory, [...(byMemory.get(memory) ?? []), info]);
  };
  const addLink = (key: string, at: number, from: string, to: string, relation: string, vFrom: number, vTo: number) => {
    const rec: LinkRecord = { key, from, to, relation, sysFrom: at, sysTo: INF, validFrom: vFrom, validTo: vTo };
    links.push(rec);
    current.set(key, rec);
  };

  for (const ev of fx.events) {
    const at = ms(ev.at);
    for (const op of ev.ops) {
      switch (op.op) {
        case "source":
          (op.chunks ?? []).forEach((content, idx) =>
            chunks.set(`${op.key}#${idx}`, { key: `${op.key}#${idx}`, source: op.key!, sourceTitle: op.title!, idx, content, at }),
          );
          break;
        case "memory":
          addVersion(op.key!, at, { title: op.title!, content: op.content!, from: op.valid_from ? ms(op.valid_from) : at, to: op.valid_to ? ms(op.valid_to) : INF, retract: false });
          break;
        case "change": {
          const retract = op.type === "retract";
          addVersion(op.memory!, at, { title: retract ? null : op.title!, content: retract ? null : op.content!, from: ms(op.valid_from!), to: op.valid_to ? ms(op.valid_to) : INF, retract });
          break;
        }
        case "batch":
          for (const p of op.proposals ?? []) proposals.set(p.key, { type: p.type, payload: p.payload });
          break;
        case "approve": {
          const p = proposals.get(op.proposal!);
          if (!p) throw new Error(`unknown proposal ${op.proposal}`);
          const pl = op.edited_payload ?? p.payload;
          const from = str(pl.valid_from) ? ms(str(pl.valid_from)!) : at;
          const to = str(pl.valid_to) ? ms(str(pl.valid_to)!) : INF;
          if (p.type === "memory" || p.type === "decision") {
            addVersion(op.as!, at, { title: str(pl.title), content: str(pl.content), from, to, retract: false });
          } else if (p.type === "version" || p.type === "retraction") {
            const retract = p.type === "retraction" || pl.change_type === "retract";
            addVersion(memRef(pl.memory_id), at, { title: retract ? null : str(pl.title), content: retract ? null : str(pl.content), from, to, retract });
          } else if (p.type === "link") {
            addLink(op.as!, at, memRef(pl.from_memory_id), memRef(pl.to_memory_id), String(pl.relation_type), from, to);
          }
          break;
        }
        case "link":
          addLink(op.key!, at, op.from!, op.to!, op.relation!, op.valid_from ? ms(op.valid_from) : at, op.valid_to ? ms(op.valid_to) : INF);
          break;
        case "end_link": {
          const cur = current.get(op.link!);
          if (!cur) throw new Error(`end_link: no current link ${op.link}`);
          cur.sysTo = at;
          addLink(op.link!, at, cur.from, cur.to, cur.relation, cur.validFrom, ms(op.valid_to!));
          break;
        }
        case "retract_link": {
          const cur = current.get(op.link!);
          if (!cur) throw new Error(`retract_link: no current link ${op.link}`);
          cur.sysTo = at;
          current.delete(op.link!);
          break;
        }
        case "conflict":
          conflicts.push({ key: op.key!, a: op.a!, b: op.b!, relation: op.relation! });
          break;
        default:
          break; // resolve, reject, council, council_decide: no effect on knowledge/link visibility
      }
    }
  }
  return { versions, byMemory, chunks, links, conflicts };
}

/** Expected knowledge_at(sys, valid): version keys (one per visible memory). `sys` = +∞ means "now". */
export function expectedKnowledge(model: FixtureModel, sys: number, valid: number): string[] {
  const out: string[] = [];
  for (const list of model.byMemory.values()) {
    let pick: VersionInfo | null = null;
    for (const v of list) {
      if (v.at > sys) continue;
      if (!within(v.validFrom, v.validTo, valid)) continue;
      if (!pick || v.at > pick.at || (v.at === pick.at && v.seq > pick.seq)) pick = v;
    }
    if (pick && !pick.retract) out.push(pick.key);
  }
  return out.sort();
}

/** Half-open [from, to) membership; an open end (+∞) contains every instant, "now" (+∞) included. */
const within = (from: number, to: number, x: number) => from <= x && (to === INF || x < to);

export const linkId = (from: string, relation: string, to: string) => `${from} -${relation}-> ${to}`;

/** Expected links_at(sys, valid) as `from -relation-> to` identities (memory keys). */
export function expectedLinks(model: FixtureModel, sys: number, valid: number): string[] {
  const visible = new Set(expectedKnowledge(model, sys, valid).map((k) => model.versions.get(k)!.memory));
  return model.links
    .filter((l) => within(l.sysFrom, l.sysTo, sys) && within(l.validFrom, l.validTo, valid) && visible.has(l.from) && visible.has(l.to))
    .map((l) => linkId(l.from, l.relation, l.to))
    .sort();
}

const textKey = (title: string | null, content: string | null) => `${title ?? ""}\u0000${content ?? ""}`;

/**
 * Index from a version's exact (title, content) to its fixture key. Carry versions written by the
 * database repeat the text of the version they re-assert, so they map to that version's key.
 */
export function versionTextIndex(model: FixtureModel): { index: Map<string, string>; ambiguous: string[] } {
  const index = new Map<string, string>();
  const ambiguous: string[] = [];
  for (const v of model.versions.values()) {
    if (v.retract) continue;
    const k = textKey(v.title, v.content);
    if (index.has(k) && index.get(k) !== v.key) ambiguous.push(`${index.get(k)} / ${v.key}`);
    else index.set(k, v.key);
  }
  return { index, ambiguous };
}

export function keyForText(index: Map<string, string>, title: string | null, content: string | null): string | null {
  return index.get(textKey(title, content)) ?? null;
}

/** Content locators for the route (ids change on every demo reset; texts do not). */
export function versionLocator(model: FixtureModel, key: string): { type: "version"; title: string; content: string } {
  const v = model.versions.get(key);
  if (!v || v.retract || !v.title || !v.content) throw new Error(`no quotable version ${key}`);
  return { type: "version", title: v.title, content: v.content };
}

export function chunkLocator(model: FixtureModel, key: string): { type: "chunk"; sourceTitle: string; idx: number } {
  const c = model.chunks.get(key);
  if (!c) throw new Error(`unknown chunk ${key}`);
  return { type: "chunk", sourceTitle: c.sourceTitle, idx: c.idx };
}

/** First version of a memory (locator for "this memory", e.g. a link endpoint). */
export function firstVersionKey(model: FixtureModel, memory: string): string {
  const list = model.byMemory.get(memory);
  if (!list?.length) throw new Error(`unknown memory ${memory}`);
  return list[0].key;
}

/** Fixture evidence reference ("@v:x.v2", "@c:src#0", "@l:key") → locators of what it names. */
export type FixtureLocator = ReturnType<typeof versionLocator> | ReturnType<typeof chunkLocator>;

export function evidenceLocators(model: FixtureModel, ref: string): FixtureLocator[] {
  const m = /^@([vcl]):(.+)$/.exec(ref);
  if (!m) throw new Error(`bad evidence ref ${ref}`);
  const [, ns, key] = m;
  if (ns === "v") return [versionLocator(model, key)];
  if (ns === "c") return [chunkLocator(model, key)];
  const link = model.links.find((l) => l.key === key);
  if (!link) throw new Error(`unknown link ${key}`);
  return [versionLocator(model, firstVersionKey(model, link.from)), versionLocator(model, firstVersionKey(model, link.to))];
}

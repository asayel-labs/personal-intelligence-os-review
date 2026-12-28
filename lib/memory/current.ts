// A memory can have several current versions (sys_to null), one per valid period: a change writes
// the new version and carries the untouched earlier period alongside it, in the same instant. Code
// that names a memory "now" must take the version valid latest, never the carried copy of its past.

/** Per memory, the current version whose valid period starts latest (ties: recorded latest). */
export function todaysVersions<T extends { memory_id: string; valid_from: string; sys_from?: string }>(rows: T[]): Map<string, T> {
  const out = new Map<string, T>();
  for (const v of rows) {
    const seen = out.get(v.memory_id);
    const later = !seen
      || Date.parse(v.valid_from) > Date.parse(seen.valid_from)
      || (Date.parse(v.valid_from) === Date.parse(seen.valid_from) && Date.parse(v.sys_from ?? "") > Date.parse(seen.sys_from ?? ""));
    if (later) out.set(v.memory_id, v);
  }
  return out;
}

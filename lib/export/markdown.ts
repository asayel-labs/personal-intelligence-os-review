// Obsidian-compatible Markdown export: one note per memory, YAML frontmatter,
// [[wikilinks]] for typed links, full version history in each note.
export type ExportMemory = { id: string; kind: string; status: string; created_at: string };
export type ExportVersion = {
  id: string; memory_id: string; version_no: number; title: string | null; content: string | null; change_type: string; change_reason: string | null;
  epistemic_status: string; valid_from: string; valid_to: string | null; sys_from: string; sys_to: string | null; retracted: boolean; redacted_at: string | null; origin: string;
};
export type ExportLink = { from_memory_id: string; to_memory_id: string; relation_type: string; reason: string; sys_to: string | null; valid_from: string; valid_to: string | null; classification: string };

/** File-system and wikilink safe title; unique per memory via a short id suffix on collision. */
export function noteName(title: string, id: string, taken: Set<string>): string {
  const base = (title || "untitled").normalize("NFC").replace(/[\\/:*?"<>|#^[\]]/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "untitled";
  let name = base;
  if (taken.has(name.toLowerCase())) name = `${base} (${id.slice(0, 8)})`;
  taken.add(name.toLowerCase());
  return name;
}

const yaml = (v: string) => JSON.stringify(v); // JSON strings are valid YAML scalars

export function toObsidian(memories: ExportMemory[], versions: ExportVersion[], links: ExportLink[]): { name: string; data: string }[] {
  const byMemory = new Map<string, ExportVersion[]>();
  for (const v of versions) byMemory.set(v.memory_id, [...(byMemory.get(v.memory_id) ?? []), v]);
  const taken = new Set<string>();
  const names = new Map<string, string>();
  const current = (id: string) => {
    const vs = (byMemory.get(id) ?? []).filter((v) => !v.sys_to && !v.retracted && !v.redacted_at);
    return vs.sort((a, b) => b.valid_from.localeCompare(a.valid_from))[0];
  };
  for (const m of [...memories].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))) {
    const latestTitle = current(m.id)?.title ?? [...(byMemory.get(m.id) ?? [])].sort((a, b) => b.version_no - a.version_no).find((v) => v.title)?.title ?? "untitled";
    names.set(m.id, noteName(latestTitle, m.id, taken));
  }
  const files: { name: string; data: string }[] = [];
  for (const m of memories) {
    const cur = current(m.id);
    const out = links.filter((l) => l.from_memory_id === m.id && !l.sys_to && names.has(l.to_memory_id));
    const history = [...(byMemory.get(m.id) ?? [])].sort((a, b) => a.sys_from.localeCompare(b.sys_from) || a.version_no - b.version_no);
    const lines = [
      "---",
      `id: ${yaml(m.id)}`,
      `kind: ${yaml(m.kind)}`,
      `status: ${yaml(m.status)}`,
      cur ? `epistemic_status: ${yaml(cur.epistemic_status)}` : null,
      cur ? `valid_from: ${yaml(cur.valid_from)}` : null,
      cur?.valid_to ? `valid_to: ${yaml(cur.valid_to)}` : null,
      `created: ${yaml(m.created_at)}`,
      "---",
      "",
      `# ${names.get(m.id)}`,
      "",
      cur?.content ?? "_No current version (retracted, merged or redacted)._",
      "",
    ].filter((l): l is string => l !== null);
    if (out.length) {
      lines.push("## Links", "");
      for (const l of out) lines.push(`- ${l.relation_type} [[${names.get(l.to_memory_id)}]] — ${l.reason}`);
      lines.push("");
    }
    lines.push("## History", "");
    for (const v of history) {
      const head = `- v${v.version_no} · ${v.change_type} · recorded ${v.sys_from}${v.sys_to ? ` (superseded ${v.sys_to})` : ""} · valid ${v.valid_from} → ${v.valid_to ?? "…"}`;
      lines.push(head);
      if (v.change_reason) lines.push(`  - reason: ${v.change_reason}`);
      if (v.redacted_at) lines.push(`  - content removed ${v.redacted_at}`);
      else if (v.content && v.change_type !== "carry") lines.push(`  - ${v.content.replace(/\n+/g, " ").slice(0, 500)}`);
    }
    lines.push("");
    files.push({ name: `${names.get(m.id)}.md`, data: lines.join("\n") });
  }
  return files;
}

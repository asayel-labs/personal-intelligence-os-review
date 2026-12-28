// Minimal, safe Markdown for model-written answer text (pure; no HTML is ever produced from text).
// Bold and inline code become styled spans; link syntax keeps only its words (answer text is not
// trusted to carry links); heading marks are dropped; bullet or numbered lines become a list.
// Anything else stays literal text, so a lone "*" in "3 * 4" survives.

export type Inline = { t: "text" | "strong" | "code"; v: string };
export type Block = { t: "p"; v: Inline[] } | { t: "list"; ordered: boolean; items: Inline[][] };

export function inline(s: string): Inline[] {
  const text = s.replace(/\[([^\]\n]+)\]\((?:[^)\s]+)\)/g, "$1");
  const out: Inline[] = [];
  const re = /(\*\*|__)(?=\S)([\s\S]*?\S)\1|`([^`\n]+)`/g;
  let last = 0;
  for (const m of text.matchAll(re)) {
    if (m.index! > last) out.push({ t: "text", v: text.slice(last, m.index) });
    out.push(m[3] !== undefined ? { t: "code", v: m[3] } : { t: "strong", v: m[2] });
    last = m.index! + m[0].length;
  }
  if (last < text.length) out.push({ t: "text", v: text.slice(last) });
  // Unpaired emphasis markers left over are not shown.
  return out.map((x) => (x.t === "text" ? { ...x, v: x.v.replace(/\*\*|__/g, "") } : x)).filter((x) => x.v.length);
}

const BULLET = /^\s*(?:[-*•]|(\d{1,2})[.)])\s+(.*)$/;

export function blocks(s: string): Block[] {
  const out: Block[] = [];
  for (const raw of s.split(/\n+/)) {
    const line = raw.replace(/^\s{0,3}#{1,6}\s+/, "").trim();
    if (!line) continue;
    const m = BULLET.exec(line);
    const prev = out[out.length - 1];
    if (m) {
      const ordered = m[1] !== undefined;
      if (prev?.t === "list" && prev.ordered === ordered) prev.items.push(inline(m[2]));
      else out.push({ t: "list", ordered, items: [inline(m[2])] });
    } else out.push({ t: "p", v: inline(line) });
  }
  return out;
}

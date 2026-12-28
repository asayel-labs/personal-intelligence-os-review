// A chosen document → statements. Pure. Code reads what the author marked:
// a labelled line ("القرار: …"), the list under a heading ("Next steps"), and a sentence that opens in the
// first person ("قررنا …", "We decided to …"). Other prose stays in the stored source and is not guessed at.
import { jaccard, normalize, tokens } from "../evolution/text.ts";
import type { MemoryKind, EpistemicStatus } from "../supabase/types.ts";
import { cleanText, fingerprint, looksLikeSteering, oneLine, sinceOf } from "./text.ts";
import type { Skipped, Statement } from "./types.ts";

const LABELS: [words: string, kind: MemoryKind, epistemic: EpistemicStatus][] = [
  ["الهدف|هدف|goal|objective", "goal", "fact"],
  ["القرار|قرار|قررنا|decision", "decision", "decision"],
  ["الموعد النهائي|آخر موعد|موعد التسليم|deadline|due date|due", "plan", "plan"],
  ["الخطة|خطة|الخطوة التالية|plan|next step", "plan", "plan"],
  ["المشروع|مشروع|project", "project", "fact"],
  ["الدرس|درس|درس مستفاد|lesson|lesson learned", "lesson", "belief"],
  ["الفكرة|فكرة|idea", "idea", "fact"],
];
const RULES = LABELS.map(([w, kind, epistemic]) => ({ re: new RegExp(`^(?:[-*•#>\\s]|\\d+[.)]\\s)*\\**(${w})\\**\\s*[:：]\\**\\s*(.+)$`, "iu"), kind, epistemic }));

/** Headings, compared after normalisation, as whole lines. The items listed under one take its kind. */
const HEADINGS: [re: RegExp, kind: MemoryKind, epistemic: EpistemicStatus][] = [
  [/^(ال)?(اهداف|هدف)( (المشروع|الفصل|العام|الفريق|المرحله))?$|^(project |our |my )?(goals?|objectives?)$/, "goal", "fact"],
  [/^(اهم |ابرز )?(ال)?قرارات?( المتخذه)?$|^(key )?decisions?( made)?$/, "decision", "decision"],
  [/^(ال)?(مهام|خطه|خطوات)( (التاليه|القادمه|المطلوبه|العمل))*$|^(next steps?|action items?|actions|to ?dos?|tasks|plan|deadlines)$|^(ال)?مواعيد( النهائيه)?$/, "plan", "plan"],
  [/^(ال)?دروس( (المستفاده|من .{1,30}))?$|^(ماذا|ما) تعلمت$|^lessons?( learn(ed|t))?$|^learnings$/, "lesson", "belief"],
  [/^(ال)?افكار$|^ideas$/, "idea", "fact"],
];
/** A sentence of the owner's own: it must open with the verb, so "Omar decided" and "if we decided" do not count. */
const OWN: [re: RegExp, kind: MemoryKind, epistemic: EpistemicStatus][] = [
  [/^(قررنا|اتفقنا|اعتمدنا) (?!بعد)\S+|^قررت (ان|الا|عدم|ال\S*[^ه ])(?= |$)|^(i|we)( have| ve)? (decided|agreed) (to|on|that|not)\b/, "decision", "decision"],
  [/^(هدفي|هدفنا) \S+|^(my|our) goal is\b/, "goal", "fact"],
  [/^(تعلمت|تعلمنا) (ان|انه|انني)(?= |$)|^(i|we)( have| ve)? learn(ed|t) that\b/, "lesson", "belief"],
  [/^(اخطط|نخطط) (ل|ان)|^(i|we) (plan|are planning|am planning) to\b/, "plan", "plan"],
];
// «قررت» can also be "she decided": after it only «أن», «ألّا», «عدم» or an action with «ال» is taken, and never a
// word ending in ة, which is usually the person ("قررت المديرة …"). Missing one is better than misattributing it.
const ITEM = /^\s*(?:[-*•–▪●○]|[0-9٠-٩]{1,2}[.)،-])\s+(.+)$/u;
const QUOTED = /^\s*(>|["“”«'])/;
export const DOCUMENT_CHARS = 200_000;
const MAX_LINES = 40;

export type LabelledLine = { kind: MemoryKind; epistemic: EpistemicStatus; title: string; content: string; quote: string };

const plain = (l: string) => normalize(l.replace(/^[\s#*_>•-]+/, "").replace(/^[0-9٠-٩]{1,2}[.)]\s+/, "").replace(/[*_:：\s]+$/, ""));

export function labelledLines(text: string): { lines: LabelledLine[]; suspicious: number } {
  const lines: LabelledLine[] = [];
  const seen = new Set<string>();
  let suspicious = 0;
  const add = (kind: MemoryKind, epistemic: EpistemicStatus, body: string, quote: string, label?: string) => {
    const said = oneLine(body.replace(/\*\*|__/g, ""), 600);
    if (said.length < 6 || (!label && /[?؟]$/.test(said))) return;
    if (looksLikeSteering(said)) return void suspicious++;
    const short = said.length <= 90 ? said.replace(/[.،]$/, "") : `${said.slice(0, 90).replace(/\s\S*$/, "")}…`;
    const content = label ? `${label}: ${said}` : said;
    if (!seen.has(content) && lines.length < MAX_LINES) lines.push({ kind, epistemic, title: short, content, quote: quote.trim().slice(0, 500) });
    seen.add(content);
  };
  let under: { kind: MemoryKind; epistemic: EpistemicStatus } | null = null;
  for (const raw of text.split("\n")) {
    if (!raw.trim()) continue; // a blank line does not end a list: exports put one between items
    const labelled = raw.length <= 1000 ? RULES.map((r) => ({ r, m: r.re.exec(raw.trim()) })).find((x) => x.m) : undefined;
    if (labelled) {
      add(labelled.r.kind, labelled.r.epistemic, labelled.m![2], raw, labelled.m![1]);
      under = null;
      continue;
    }
    const heading = raw.length <= 80 ? HEADINGS.find(([re]) => re.test(plain(raw))) : undefined;
    if (heading) {
      under = { kind: heading[1], epistemic: heading[2] };
      continue;
    }
    const item = raw.length <= 1000 ? ITEM.exec(raw) : null;
    if (item && under) {
      add(under.kind, under.epistemic, item[1], raw);
      continue;
    }
    if (!item) under = null; // prose or another heading: the list is over
    if (raw.length > 5000 || QUOTED.test(raw)) continue;
    for (const sentence of (item ? item[1] : raw).split(/(?<=[.!؟?])\s+/)) {
      const n = normalize(sentence);
      const own = OWN.find(([re]) => re.test(n));
      if (own) add(own[1], own[2], sentence, sentence);
    }
  }
  return { lines, suspicious };
}

/**
 * Pairs the lines of two readings of one document: an unchanged line, an edited one (same label, most
 * similar words), a new one, or one that is gone. Without this an edit would look like a new decision.
 */
export function pairLines(before: LabelledLine[], after: LabelledLine[]): Map<LabelledLine, LabelledLine> {
  const pairs = new Map<LabelledLine, LabelledLine>();
  const free = new Set(before);
  for (const a of after) for (const b of free) if (a.kind === b.kind && a.content === b.content) { pairs.set(a, b); free.delete(b); break; }
  const scored = after.filter((a) => !pairs.has(a)).flatMap((a) => [...free].filter((b) => b.kind === a.kind).map((b) => ({ a, b, s: jaccard(tokens(a.content), tokens(b.content)) })));
  for (const { a, b, s } of scored.sort((x, y) => y.s - x.s)) if (s >= 0.4 && !pairs.has(a) && free.has(b)) { pairs.set(a, b); free.delete(b); }
  return pairs;
}

export function documentStatements(file: { id: string; name: string; modifiedTime?: string; createdTime?: string }, raw: string, previousText: string | null, idByFingerprint: ReadonlyMap<string, string>, now: string) {
  const name = oneLine(file.name, 200) || file.id;
  const head = `Google Drive: ${name}\n\n`;
  const body = cleanText(raw).slice(0, DOCUMENT_CHARS);
  const { lines, suspicious } = labelledLines(body);
  const before = previousText ? labelledLines(previousText).lines : [];
  const pairs = pairLines(before, lines);
  const used = new Set<string>();
  const statements: Statement[] = lines.map((l) => {
    const was = pairs.get(l);
    const known = idByFingerprint.get(fingerprint(was ?? l));
    let externalId = known && !used.has(known) ? known : `file:${file.id}#${fingerprint(l).slice(0, 16)}`;
    if (used.has(externalId)) externalId = `${externalId}-${used.size}`;
    used.add(externalId);
    return { externalId, kind: l.kind, title: l.title, content: l.content, epistemic: l.epistemic, since: sinceOf(file.modifiedTime, now), quote: l.quote };
  });
  const gone = [...idByFingerprint.values()].filter((id) => !used.has(id));
  const skipped: Partial<Record<Skipped, number>> = suspicious ? { suspicious } : {};
  return { text: head + body, statements, gone, skipped };
}

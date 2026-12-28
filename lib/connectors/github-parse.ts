// GitHub fields → statements. Pure. A repository is read as a project, never as code: its
// description, the opening of its README, its latest release and its milestones.
import { cleanText, dayText, looksLikeSteering, oneLine, sinceOf } from "./text.ts";
import type { Skipped, Statement } from "./types.ts";

export type GhRepo = {
  id: number; name: string; full_name: string; private?: boolean; archived?: boolean; description?: string | null; homepage?: string | null;
  language?: string | null; topics?: string[]; created_at?: string; updated_at?: string; pushed_at?: string; html_url?: string;
};
export type GhRelease = { id: number; tag_name: string; name?: string | null; body?: string | null; draft?: boolean; prerelease?: boolean; published_at?: string | null };
export type GhMilestone = { number: number; title: string; description?: string | null; state: "open" | "closed"; due_on?: string | null; closed_at?: string | null; created_at?: string; updated_at?: string };

const README_CHARS = 40_000;
const sentence = (s: string) => (s && !/[.!?؟…]$/.test(s) ? `${s}.` : s);

/** The first paragraph of prose: headings, badges, tables, lists, quotes, HTML and code are not it. */
export function readmeIntro(md: string): { intro: string; suspicious: boolean } {
  let suspicious = false;
  const body = md.replace(/```[\s\S]*?(```|$)/g, "\n\n").replace(/<!--[\s\S]*?-->/g, "").slice(0, README_CHARS);
  for (const block of body.split(/\n\s*\n/)) {
    const lines = block.split("\n").map((l) => l.trim()).filter((l) => l && !/^(#|=+$|-+$|\||>|[-*+]\s|\d+\.\s|!\[|\[!\[|<|\[[^\]]+\]:)/.test(l));
    const plain = lines.join(" ").replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1").replace(/<[^>]+>/g, "").replace(/[*_`~]/g, "").replace(/\s+/g, " ").trim();
    if (plain.length < 40) continue;
    if (looksLikeSteering(plain)) {
      suspicious = true;
      continue;
    }
    if (plain.length <= 400) return { intro: plain, suspicious };
    const cut = plain.slice(0, 400);
    const end = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("؟ "), cut.lastIndexOf("! "));
    return { intro: end > 80 ? cut.slice(0, end + 1) : `${cut.slice(0, cut.lastIndexOf(" "))}…`, suspicious };
  }
  return { intro: "", suspicious };
}

export function repoStatements(input: { repo: GhRepo; readme: string | null; releases: GhRelease[]; milestones: GhMilestone[] }, known: ReadonlySet<string>, now: string) {
  const { repo } = input;
  const base = `repo:${repo.id}`;
  const name = oneLine(repo.name, 100) || String(repo.id);
  const lines: string[] = [`GitHub: ${oneLine(repo.full_name, 200)}`];
  const statements: Statement[] = [];
  const skipped: Partial<Record<Skipped, number>> = {};
  const skip = (k: Skipped) => void (skipped[k] = (skipped[k] ?? 0) + 1);
  const line = (label: string, value: string) => {
    const l = `${label}: ${value}`;
    lines.push(l);
    return l;
  };

  // The project itself.
  let description = oneLine(repo.description, 350);
  const quotes: string[] = [];
  if (description) quotes.push(line("Description", description));
  if (description && looksLikeSteering(description)) {
    description = "";
    quotes.length = 0;
    skip("suspicious");
  }
  const readme = cleanText(input.readme ?? "").slice(0, README_CHARS);
  const { intro, suspicious } = readmeIntro(readme);
  if (suspicious) skip("suspicious");
  // Beside the description, so that one quotation covers everything the statement says.
  if (intro) quotes.push(line("README opens with", intro));
  const language = oneLine(repo.language, 40);
  if (language) quotes.push(line("Main language", language));
  if (repo.archived) quotes.push(line("Archived", "yes"));
  // The README often opens with the description: the longer of the two then says both.
  const about = intro.includes(description) ? sentence(intro) || sentence(description) : description.includes(intro) ? sentence(description) : `${sentence(description)} ${sentence(intro)}`;
  if (about || repo.archived) {
    statements.push({
      externalId: base, kind: "project", title: name, epistemic: "fact",
      content: [about, language && `اللغة الأساسية: ${language}.`, repo.archived && "المستودع مؤرشف على GitHub."].filter(Boolean).join(" "),
      since: sinceOf(repo.archived ? repo.updated_at : known.has(base) ? repo.pushed_at ?? repo.updated_at : repo.created_at, now),
      quote: quotes.join("\n") || lines[0],
    });
  } else skip("irrelevant"); // an unnamed, undescribed repository says nothing

  // The latest stable release only: each new one replaces the previous state, so evolution keeps the history.
  const release = input.releases.filter((r) => !r.draft && !r.prerelease && r.published_at).sort((a, b) => Date.parse(b.published_at!) - Date.parse(a.published_at!))[0];
  if (release) {
    const tag = oneLine(release.tag_name, 80);
    const label = oneLine(release.name, 120);
    const quote = line("Latest release", `${tag}${label && label !== tag ? ` (${label})` : ""}, published ${release.published_at!.slice(0, 10)}`);
    if (looksLikeSteering(`${tag} ${label}`)) skip("suspicious");
    else
      statements.push({
        externalId: `${base}:release`, kind: "fact", title: `آخر إصدار من ${name}`, epistemic: "fact", partOf: base,
        content: `أحدث إصدار منشور هو ${tag}${label && label !== tag ? ` «${label}»` : ""}، بتاريخ ${dayText(release.published_at!)}.`,
        since: sinceOf(release.published_at, now), quote,
      });
  }

  // Milestones: what is open now, and the end of what was followed.
  for (const m of input.milestones) {
    const id = `${base}:milestone:${m.number}`;
    if (m.state === "closed" && !known.has(id)) {
      skip("irrelevant");
      continue;
    }
    const title = oneLine(m.title, 160);
    const about = oneLine(m.description, 300);
    if (!title) continue;
    const quote = line("Milestone", `${title} (${m.state}${m.due_on ? `, due ${m.due_on.slice(0, 10)}` : ""}${m.closed_at ? `, closed ${m.closed_at.slice(0, 10)}` : ""})`);
    if (about) line("About it", about);
    if (looksLikeSteering(`${title} ${about}`)) {
      skip("suspicious");
      continue;
    }
    const state = m.state === "closed" ? `اكتملت هذه المرحلة في ${dayText(m.closed_at ?? now)}.` : m.due_on ? `مرحلة مفتوحة، موعدها ${dayText(m.due_on)}.` : "مرحلة مفتوحة بلا موعد.";
    statements.push({
      externalId: id, kind: "plan", title: `${title} — ${name}`, epistemic: m.state === "closed" ? "fact" : "plan", partOf: base,
      content: [sentence(about), state].filter(Boolean).join(" "),
      since: sinceOf(m.state === "closed" ? m.closed_at : known.has(id) ? m.updated_at : m.created_at, now), quote,
    });
  }
  if (readme) lines.push("", "README", "", readme);
  return { text: lines.join("\n"), statements, skipped };
}

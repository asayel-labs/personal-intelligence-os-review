import { UNTRUSTED_RULES, wrapUntrusted } from "../ai/untrusted.ts";
import { dateFacts } from "../ai/dates.ts";
import { ADDRESS_HER, NO_INVENTED_LINKS } from "../ai/voice.ts";
import type { AnonymousPeer } from "./anonymize.ts";
import { EVIDENCE_ITEM_CHARS, type AdvisorRole, type Assessment, type DisagreementMap, type EvidenceRef, type Review } from "./protocol.ts";

/**
 * Prompt builders — pure and deterministic given their inputs (incl. the nonce), so a stored
 * turn's prompt can be rebuilt and checked against its `prompt_sha256`.
 * Isolation is structural: `assessmentPrompt` has no parameter through which another
 * advisor's text could enter.
 */
export const PROMPT_VERSION = "council-v7"; // v7: dates compared in code; v6: quoted facts first, then what they mean together; her earlier decisions lead; feminine address

export type PackItem = { ref: EvidenceRef; title: string; text: string };

const NO_CONFIDENCE = "Never state numeric confidence, probabilities or percentages.";
const LANGUAGE = "Write in the language of the decision question (Arabic or English).";
const PLAIN = "Plain text only: no Markdown (no **, #, bullet marks or links). Be brief: every field is read on a small screen. Use plain everyday words, as you would speak to the person deciding; never mention internal terms such as evidence pack, item labels (E1), frame, version or advisor letters.";

const TODAY =
  "Time: the date given in the framed question is today. Where each full date stands against it is given after the evidence, computed by the app: rely on it. When one has already passed, say so plainly and judge the question as things stand today; never call a reason still valid when the date it rested on is behind us, and never assume that what was planned for that date was done.";

const EARLIER_DECISIONS =
  "Her own earlier decisions come first: when an item records a decision, commitment or refusal of hers on this same matter, start from it. Say whether the option would break it, the reason recorded for it, and whether that reason still holds. What the question states about her counts as stated by her: never call it undocumented or missing.";

const ROLE_BRIEF: Record<AdvisorRole, string> = {
  strategic: "the STRATEGIC lens: long-term direction, goals, opportunity cost, and where each option leads a year or more from now.",
  technical: "the TECHNICAL lens: feasibility, resources, effort, execution cost and concrete constraints of each option.",
  critical: "the CRITICAL (risk) lens: failure modes, downside, irreversibility, and what could make each option fail. Be the strongest honest sceptic.",
  creative: "the CREATIVE lens: options and reframings that have not been raised, third paths, and ways to test cheaply before committing.",
};

const CITE_RULES = [
  "Evidence items are the user's own knowledge, given below with a short label (E1, E2, …) and an id like version:<uuid> or chunk:<uuid>.",
  "Citations you return always use the full {type, id}; the short labels only abbreviate what other texts cited.",
  "When an argument rests on the user's knowledge, cite the item(s) with {type, id} and a short quote copied character-for-character from the item.",
  "Cite only ids that appear in the evidence pack. Never invent ids. If nothing in the pack supports a point, say so and give no citation.",
].join("\n");

/**
 * Steps 2 and 3 use ONE system prompt for all four advisors and put the lens after the shared
 * frame + evidence pack, so the four calls of a step share their longest possible prefix
 * (provider-side prompt caching). The lens text itself is unchanged.
 */
export function lensLine(advisor: AdvisorRole): string {
  return `Your lens: ${ROLE_BRIEF[advisor]}`;
}

export function systemPrompt(step: 2 | 3 | 4 | 5): string {
  const head = "You take part in a bounded decision protocol for one user about their own decision.";
  switch (step) {
    case 2:
      return [
        head,
        "You are one of four independent advisors. You assess the decision through the lens given at the end of the request.",
        "You see only the framed question and the evidence pack. Form your own view.",
        "Return: your position in one or two sentences (which option you favour and why, or that the evidence is insufficient), your top arguments (at most three, one sentence each), the key assumption your position depends on, and what would change your mind (one sentence each).",
        "Do not name your role or refer to yourself as an advisor of any kind: your text will be shown to the others anonymously.",
        EARLIER_DECISIONS, NO_INVENTED_LINKS, TODAY, CITE_RULES, UNTRUSTED_RULES, NO_CONFIDENCE, LANGUAGE, ADDRESS_HER, PLAIN,
      ].join("\n");
    case 3:
      return [
        head,
        "You are an advisor reviewing three anonymous peer assessments labelled A, B and C. Your lens (given in the request) stays the same.",
        "Name the single strongest argument that opposes your position (give the peer label and restate it fairly), then either concede it or rebut it.",
        "A rebuttal must rest on evidence items (cite them) or on a specific flaw in the argument's reasoning. Do not guess who wrote what.",
        "Finish with your updated position in one or two sentences.",
        NO_INVENTED_LINKS, TODAY, CITE_RULES, UNTRUSTED_RULES, NO_CONFIDENCE, LANGUAGE, ADDRESS_HER, PLAIN,
      ].join("\n");
    case 4:
      return [
        head,
        "You are the recorder. Extract, do not judge, and add no arguments of your own.",
        "From the four assessments and four cross-reviews, list: points all or most advisors agree on; live disagreements (the point, and each side's position naming advisors by role); assumptions that remain unverified; information that is missing and would settle a disagreement.",
        "Keep each entry to one sentence, most important first, and at most three entries per list; never repeat the same point in two lists.",
        "Missing information is only what neither the question nor the assessments state.",
        UNTRUSTED_RULES, NO_CONFIDENCE, LANGUAGE, ADDRESS_HER, PLAIN,
      ].join("\n");
    case 5:
      return [
        head,
        "You are the chair: a judge, not an advisor. Add NO new arguments, facts or options. Weigh only what the advisors argued and what the evidence pack shows.",
        "Return a recommendation: one short sentence saying what to do, then at most one sentence saying why (under 50 words in total).",
        "Then the reasoning as a list of AT MOST 10 claims (an eleventh claim makes the whole answer invalid). Each claim is one sentence with a kind:",
        "- fact: stated directly in an evidence item. MUST cite it with a quote copied character-for-character from the item.",
        "- inference: what the facts mean for this decision. Cite every item it rests on, with a short quote from each; it says only what follows from them.",
        "- assumption: something an advisor's position depends on without support. Cite the item that states it, if any.",
        "- conflict: evidence items or advisors that disagree. Cite the items.",
        "- outdated: an item that was believed earlier but is superseded. Cite it.",
        "- missing: information the decision needs that the evidence does not contain. No citations.",
        "- uncertain: weak or ambiguous support.",
        "Do not state the same point twice, in claims or elsewhere. Missing information or an assumption already listed in the disagreement map is not repeated as a claim; add a missing or assumption claim only for something the map does not list.",
        "Order the reasoning so it reads as one argument she can check step by step:",
        "1. Two to four facts that decide the question, each its own 'fact' claim with its own quote, the most decisive first. An earlier decision or refusal of hers on this matter is always one of them. Say each in your own plain words and never fold a fact into an inference.",
        "2. Then one to three inferences, each building on the one before: first what these facts mean together (because, so), then the real cost or trade-off, including the strongest reason on the other side when the advisors raised one, then the condition under which the answer would differ.",
        "Leave out anything that does not bear on the decision, such as a general goal that no fact ties to this choice.",
        "Then: what would change this recommendation (at most three, one sentence each), and a decision record (a title of under ten words and a statement of at most three sentences, in the first person, that she may adopt as her decision, including what would make her revisit it).",
        "If the evidence cannot support a recommendation, recommend gathering the missing information and say so.",
        EARLIER_DECISIONS, NO_INVENTED_LINKS, TODAY, CITE_RULES, UNTRUSTED_RULES, NO_CONFIDENCE, LANGUAGE, ADDRESS_HER, PLAIN,
      ].join("\n");
  }
}

/** Deterministic step-1 frame from a localized template (no model call). */
export function buildFrame(template: string, question: string, evidenceCount: number, asOfDate: string): string {
  const q = question.replace(/\s+/gu, " ").trim();
  return template.replace("{question}", q).replace("{count}", String(evidenceCount)).replace("{date}", asOfDate);
}

export function evidencePack(items: PackItem[], nonce: string): string {
  if (items.length === 0) return "Evidence pack: empty — nothing in the user's knowledge matched this decision.";
  const blocks = items.map((it, i) => {
    const body = it.ref.type === "chunk" ? `[source: ${it.title.slice(0, 200)}]\n${it.text.slice(0, EVIDENCE_ITEM_CHARS)}` : it.text.slice(0, EVIDENCE_ITEM_CHARS);
    return `item E${i + 1} = ${it.ref.type}:${it.ref.id}\n${wrapUntrusted(body, "evidence", nonce)}`;
  });
  return `Evidence pack (${items.length} items, frozen when the session started):\n\n${blocks.join("\n\n")}`;
}

function framed(frame: string, nonce: string) {
  return `Decision question, as framed:\n${wrapUntrusted(frame, "question", nonce)}`;
}

/** Pack id → short label (E1…). Citations of another advisor are shown by label, not by full id. */
type Labels = Map<string, string> | null;
export function packLabels(pack: PackItem[]): Map<string, string> {
  return new Map(pack.map((p, i) => [`${p.ref.type}:${p.ref.id}`, `E${i + 1}`]));
}

/** `labels` null: citations are omitted (the reader has no pack to resolve them, e.g. the recorder). */
function cites(list: { type: string; id: string }[], labels: Labels): string {
  if (!labels || !list.length) return "";
  return ` [cites: ${list.map((c) => labels.get(`${c.type}:${c.id}`) ?? `${c.type}:${c.id}`).join(", ")}]`;
}

function assessmentText(a: Assessment, labels: Labels): string {
  const args = a.arguments.map((g, i) => `${i + 1}. ${g.text}${cites(g.citations, labels)}`).join("\n");
  return `Position: ${a.position}\nArguments:\n${args}\nKey assumption: ${a.key_assumption}\nWould change their mind: ${a.would_change_mind}`;
}

/** Every full date in the question and the items, compared with the session's day. Same text for all advisors. */
function dates(input: { frame: string; pack: PackItem[]; today: string }): string {
  return dateFacts([input.frame, ...input.pack.map((p) => p.text.slice(0, EVIDENCE_ITEM_CHARS))], input.today);
}

/** Step 2. Inputs: the frame and the evidence pack — nothing else exists in scope. */
export function assessmentPrompt(input: { frame: string; pack: PackItem[]; today: string; nonce: string; advisor: AdvisorRole }): string {
  return `${framed(input.frame, input.nonce)}\n\n${evidencePack(input.pack, input.nonce)}\n\n${dates(input)}\n\n${lensLine(input.advisor)}\n\nGive your independent assessment.`;
}

/** Step 3. Peers arrive already anonymized and shuffled (see anonymizePeers). */
export function reviewPrompt(input: { frame: string; pack: PackItem[]; today: string; nonce: string; advisor: AdvisorRole; own: Assessment; peers: AnonymousPeer<Assessment>[] }): string {
  const labels = packLabels(input.pack);
  const peers = input.peers.map((p) => `Peer ${p.label}:\n${wrapUntrusted(assessmentText(p.content, labels), "peer", input.nonce)}`).join("\n\n");
  return [
    framed(input.frame, input.nonce),
    evidencePack(input.pack, input.nonce),
    dates(input),
    lensLine(input.advisor),
    `Your own earlier assessment:\n${wrapUntrusted(assessmentText(input.own, labels), "own", input.nonce)}`,
    `Anonymous peer assessments:\n\n${peers}`,
    "Review them as instructed.",
  ].join("\n\n");
}

export type NamedAssessment = { advisor: AdvisorRole; assessment: Assessment };
export type NamedReview = { advisor: AdvisorRole; review: Review; opposing: AdvisorRole | null };

function reviewText(r: NamedReview): string {
  const who = r.opposing ? `the ${r.opposing} advisor` : `peer ${r.review.strongest_opposing.peer}`;
  return `Strongest opposing argument (from ${who}): ${r.review.strongest_opposing.argument}\nResponse: ${r.review.response}\nReasoning: ${r.review.reasoning}\nUpdated position: ${r.review.updated_position}`;
}

function transcript(assessments: NamedAssessment[], reviews: NamedReview[], nonce: string, labels: Labels): string {
  const a = assessments.map((x) => `${x.advisor} advisor — assessment:\n${wrapUntrusted(assessmentText(x.assessment, labels), "advisor", nonce)}`).join("\n\n");
  const r = reviews.map((x) => `${x.advisor} advisor — cross-review:\n${wrapUntrusted(reviewText(x), "advisor", nonce)}`).join("\n\n");
  return `${a}\n\n${r}`;
}

/** Step 4. */
export function mapPrompt(input: { frame: string; nonce: string; assessments: NamedAssessment[]; reviews: NamedReview[] }): string {
  // The recorder has no evidence pack and does not judge citations: they are left out.
  return `${framed(input.frame, input.nonce)}\n\n${transcript(input.assessments, input.reviews, input.nonce, null)}\n\nProduce the disagreement map.`;
}

function mapText(m: DisagreementMap): string {
  const list = (xs: string[]) => (xs.length ? xs.map((x) => `- ${x}`).join("\n") : "- (none)");
  return [
    `Agreements:\n${list(m.agreements)}`,
    `Live disagreements:\n${list(m.disagreements.map((d) => `${d.point} — ${d.positions}`))}`,
    `Unresolved assumptions:\n${list(m.unresolved_assumptions)}`,
    `Missing information:\n${list(m.missing_information)}`,
  ].join("\n");
}

/** Step 5. */
export function synthesisPrompt(input: { frame: string; pack: PackItem[]; today: string; nonce: string; assessments: NamedAssessment[]; reviews: NamedReview[]; map: DisagreementMap }): string {
  return [
    framed(input.frame, input.nonce),
    evidencePack(input.pack, input.nonce),
    dates(input),
    transcript(input.assessments, input.reviews, input.nonce, packLabels(input.pack)),
    `Disagreement map:\n${wrapUntrusted(mapText(input.map), "map", input.nonce)}`,
    "Give the chair's synthesis.",
  ].join("\n\n");
}

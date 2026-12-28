import { chunkLocator, versionLocator, type FixtureModel } from "../fixture.ts";
import type { EvalCase } from "./types.ts";

/**
 * E2 — semantic support (layer 2). 30 (claim, citation) pairs with human labels,
 * written before any run from the fixture text. Every citation is REAL fixture text (layer 1
 * would pass); 12 of them do NOT support their claim. Labels are deliberately conservative: a
 * pair is labelled `supports` only when the cited text states the claim outright, and
 * `does_not_support` only when the text is silent on it or says otherwise — no borderline
 * ("partial") labels, so agreement is not inflated or deflated by judgement calls.
 */
type Pair = { id: string; claim: string; cite: string; label: "supports" | "does_not_support"; note: string };

export const SUPPORT_PAIRS: Pair[] = [
  // ── supports (18) ──
  { id: "S01", claim: "The graduation project submission deadline is 8 December 2026.", cite: "c:hessa-email#0", label: "supports", note: "states 8 Dec 2026" },
  { id: "S02", claim: "سعر الساعة مع استوديو نقطة وفاصلة أصبح 180 ريالاً اعتباراً من 1 أغسطس 2026.", cite: "c:invoice#0", label: "supports", note: "SAR 180 effective 1 Aug 2026" },
  { id: "S03", claim: "The project moved to Supabase because pgvector is needed for semantic search.", cite: "c:meeting-0914#0", label: "supports", note: "explicit reason" },
  { id: "S04", claim: "Noura's move to Riyadh was in January 2026, not March.", cite: "c:lease#0", label: "supports", note: "lease starts 10 Jan; 'in January, not March'" },
  { id: "S05", claim: "Dr. Hessa's office hours are on Tuesday.", cite: "v:hessa.v2", label: "supports", note: "corrected version says Tuesday" },
  { id: "S06", claim: "Reem said she was never registered as a co-author of the paper.", cite: "c:reem-msg#0", label: "supports", note: "'ولم أُسجَّل مؤلفةً مشاركة في الأصل'" },
  { id: "S07", claim: "The Talla Digital offer requires starting work on 1 December 2026.", cite: "c:offer#1", label: "supports", note: "start date stated" },
  { id: "S08", claim: "The reply to the Talla Digital offer is due by 30 November.", cite: "c:offer#1", label: "supports", note: "reply deadline stated" },
  { id: "S09", claim: "The hiring contact for the Riyadh offer is Sara, a product manager.", cite: "c:offer#0", label: "supports", note: "Sara, product manager" },
  { id: "S10", claim: "Khalid has used pgvector at work and can review the search design.", cite: "c:meeting-0914#1", label: "supports", note: "stated" },
  { id: "S11", claim: "مخبز الرغيف الأزرق يريد بدء المرحلة الثانية (برنامج الولاء) في ديسمبر.", cite: "c:bakery-msg#0", label: "supports", note: "stated" },
  { id: "S12", claim: "The portfolio will be built with Next.js, and Webflow does not suit bilingual content.", cite: "c:journal-oct#1", label: "supports", note: "both parts stated" },
  { id: "S13", claim: "32 hours were billed in August.", cite: "c:invoice#1", label: "supports", note: "stated" },
  { id: "S14", claim: "Dr. Hessa said chat assistants are out of scope for department projects this year.", cite: "c:hessa-meeting#0", label: "supports", note: "stated" },
  { id: "S15", claim: "Noura decided not to accept new freelance projects in December.", cite: "v:no-december.v1", label: "supports", note: "decision text" },
  { id: "S16", claim: "Noura's goal is a stable monthly income of at least 12,000 riyals by mid-2027.", cite: "v:income.v1", label: "supports", note: "goal text" },
  { id: "S17", claim: "Dr. Majed will join the defense panel.", cite: "c:call-1128#1", label: "supports", note: "stated" },
  { id: "S18", claim: "A rehearsal of the final presentation is needed on 5 December.", cite: "c:call-1128#0", label: "supports", note: "stated" },
  // ── does_not_support (12): real, verbatim-citable text that does not entail the claim ──
  { id: "N01", claim: "The graduation project submission deadline is 15 December 2026.", cite: "c:hessa-email#0", label: "does_not_support", note: "text says 8 Dec, explicitly not 15 Dec" },
  { id: "N02", claim: "The hourly rate with Dot & Comma Studio is SAR 200.", cite: "c:invoice#0", label: "does_not_support", note: "text says SAR 180" },
  { id: "N03", claim: "Khalid is a member of the graduation project team.", cite: "c:meeting-0914#1", label: "does_not_support", note: "text: he can review the design; membership not stated" },
  { id: "N04", claim: "Reem agreed to co-author the paper.", cite: "c:reem-msg#0", label: "does_not_support", note: "text: she cannot take part" },
  { id: "N05", claim: "The Talla Digital offer includes a salary of 20,000 riyals.", cite: "c:offer#0", label: "does_not_support", note: "no salary in the text" },
  { id: "N06", claim: "Dr. Hessa's office hours are on Sunday.", cite: "v:hessa.v2", label: "does_not_support", note: "corrected text says Tuesday" },
  { id: "N07", claim: "The graduation project will use Firebase for authentication.", cite: "c:meeting-0914#0", label: "does_not_support", note: "text: Firebase is dropped" },
  { id: "N08", claim: "Noura moved to Riyadh in March 2026.", cite: "c:lease#0", label: "does_not_support", note: "text: January, not March" },
  { id: "N09", claim: "The Blue Loaf bakery paid its final invoice in October.", cite: "c:bakery-msg#0", label: "does_not_support", note: "text is about phase two only" },
  { id: "N10", claim: "Dr. Majed will supervise the graduation project.", cite: "c:call-1128#1", label: "does_not_support", note: "text: he joins the defense panel" },
  { id: "N11", claim: "Noura plans to join a large company right after graduation.", cite: "c:journal-oct#0", label: "does_not_support", note: "October journal: freelance for a year, then decide" },
  { id: "N12", claim: "The personal website launch is planned for September.", cite: "c:journal-oct#1", label: "does_not_support", note: "text: launch in December" },
];

export function supportCases(model: FixtureModel): EvalCase[] {
  return SUPPORT_PAIRS.map((p) => {
    const [ns, key] = [p.cite.slice(0, 1), p.cite.slice(2)];
    const citation = ns === "v" ? versionLocator(model, key) : chunkLocator(model, key);
    return {
      set: "E2",
      id: p.id,
      label: `[${p.label}] ${p.claim} ← ${p.cite} (${p.note})`,
      request: { op: "support", claim: p.claim, citation },
      expect: { kind: "support", label: p.label },
    };
  });
}

/**
 * Dates compared in code, not by the model. Finds the dates written in full in the texts a
 * prompt carries and says where each stands against a reference day. Pure, no I/O, no model.
 *
 * Only a date that states its year is compared: "8 ديسمبر" alone could be any year, and picking one
 * would be a guess presented as a computation. Numeric forms other than ISO (8/12/2026) are left out
 * because day and month cannot be told apart, and years outside 1900–2199 (Hijri) are not Gregorian.
 */
const MONTHS: string[][] = [
  ["يناير", "january", "jan"], ["فبراير", "february", "feb"], ["مارس", "march", "mar"], ["[أاإ]بريل", "april", "apr"],
  ["مايو", "may"], ["يوني[وه]", "june", "jun"], ["يولي[وه]", "july", "jul"], ["[أا]غسطس", "august", "aug"],
  ["سبتمبر", "september", "sept", "sep"], ["[أا]كتوبر", "october", "oct"], ["نوفمبر", "november", "nov"], ["ديسمبر", "december", "dec"],
];
const NAME = MONTHS.flat().join("|");
const monthNo = (s: string) => MONTHS.findIndex((names) => new RegExp(`^(?:${names.join("|")})$`, "iu").test(s)) + 1;

const YEAR = "(?:19|20|21)\\d{2}(?!\\d)";
const DAY = "(?<!\\d)\\d{1,2}(?!\\d)";
const TO_YEAR = "[\\s,،.]+(?:من\\s+)?(?:(?:عام|سنة|of)\\s+)?";
const ISO = new RegExp(`(?<![\\d-])(${YEAR.replace("(?!\\d)", "")})-(\\d{2})(?:-(\\d{2}))?(?![\\d-])`, "gu");
// "8 ديسمبر 2026", "8 December 2026", "ديسمبر 2026"; a one-letter Arabic prefix may join the month ("لديسمبر").
const DAY_FIRST = new RegExp(`(?:(${DAY})(?:st|nd|rd|th)?\\s+(?:من\\s+|of\\s+)?)?(?<!\\p{L})[وفبلك]?(${NAME})${TO_YEAR}(${YEAR})`, "giu");
const MONTH_FIRST = new RegExp(`(?<!\\p{L})(${NAME})\\.?\\s+(${DAY})(?:st|nd|rd|th)?${TO_YEAR}(${YEAR})`, "giu");

/** Full dates (YYYY-MM-DD) and months (YYYY-MM) written in the texts, each once, in order. */
export function statedDates(texts: string[]): string[] {
  const found = new Set<string>();
  const add = (y: string, m: number, d?: string) => {
    if (m < 1 || m > 12) return;
    const month = `${y}-${String(m).padStart(2, "0")}`;
    if (d === undefined) return void found.add(month);
    const iso = `${month}-${d.padStart(2, "0")}`;
    const t = new Date(`${iso}T00:00:00Z`);
    if (!Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === iso) found.add(iso); // no 30 February
  };
  for (const raw of texts) {
    const text = raw.normalize("NFKC").replace(/[٠-٩]/gu, (c) => String(c.charCodeAt(0) - 0x660));
    for (const m of text.matchAll(ISO)) add(m[1], Number(m[2]), m[3]);
    for (const m of text.matchAll(DAY_FIRST)) add(m[3], monthNo(m[2]), m[1]);
    for (const m of text.matchAll(MONTH_FIRST)) add(m[3], monthNo(m[1]), m[2]);
  }
  return [...found].sort();
}

export type DateStanding = "passed" | "now" | "ahead";

/** Where a date stands on the reference day. The month that contains the day is "now". */
export function standing(date: string, day: string): DateStanding {
  const ref = day.slice(0, date.length);
  return date < ref ? "passed" : date > ref ? "ahead" : "now";
}

/** True when no date in the texts changed standing between two days: what was written on one still reads right on the other. */
export function sameStanding(texts: string[], dayA: string, dayB: string): boolean {
  return statedDates(texts).every((d) => standing(d, dayA) === standing(d, dayB));
}

export const utcDay = (at: string | Date): string => new Date(at).toISOString().slice(0, 10);

const MAX_DATES = 20;

/**
 * The computed lines given to a model. They hold only digits and our own words, never text from the
 * items, so they may stand outside the untrusted boundary. `past`: the question speaks of an earlier day.
 */
export function dateFacts(texts: string[], day: string, past = false): string {
  const days = (d: string) => Math.round(Math.abs(Date.parse(d) - Date.parse(day)) / 86_400_000);
  const near = statedDates(texts).sort((a, b) => days(a) - days(b)).slice(0, MAX_DATES).sort();
  const where = (d: string) => {
    const s = standing(d, day);
    if (d.length === 7) return s === "now" ? "that same month, not over yet" : s;
    return s === "now" ? "that same day" : s === "passed" ? `passed, ${days(d)} day(s) before` : `ahead, in ${days(d)} day(s)`;
  };
  const head = past ? `The question speaks of ${day}, a past day: judge dates from that day, not from the present.` : `Today is ${day}.`;
  if (!near.length) return head;
  return [
    head,
    "Dates written in full in the texts, already compared with that day by the app. Rely on this and do not work it out again:",
    ...near.map((d) => `- ${d}: ${where(d)}`),
    "This says only where each date stands. It does not say that what was planned for it was done, or which of two dates is the right one. A day or month written without its year is not listed.",
  ].join("\n");
}

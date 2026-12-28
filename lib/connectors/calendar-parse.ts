// Google Calendar events → statements. Pure. Only a title and its dates are ever requested
// (see google-calendar.ts), and only events that matter to the owner's goals or are commitments are kept.
import { dayText, isCommitment, isSensitive, looksLikeSteering, oneLine, sinceOf } from "./text.ts";
import type { ReadContext, Skipped, Statement } from "./types.ts";

export type GcalTime = { date?: string; dateTime?: string };
export type GcalEvent = {
  id: string; status?: "confirmed" | "tentative" | "cancelled"; summary?: string; start?: GcalTime; end?: GcalTime; recurrence?: string[]; recurringEventId?: string;
  created?: string; updated?: string; eventType?: string; visibility?: string;
};

const HORIZON_DAYS = 370;
const FREQ: Record<string, string> = { DAILY: "يوميًا", WEEKLY: "أسبوعيًا", MONTHLY: "شهريًا", YEARLY: "سنويًا" };
const at = (t: GcalTime | undefined) => t?.date ?? t?.dateTime ?? "";
/** "10:00" as written in the event's own zone. */
const hour = (t: GcalTime | undefined) => /T(\d{2}:\d{2})/.exec(t?.dateTime ?? "")?.[1] ?? "";

/** The last day of an all-day event: Google's end date is the day after it. */
function lastDay(e: GcalEvent): string {
  if (!e.end?.date) return at(e.end).slice(0, 10);
  return new Date(Date.parse(`${e.end.date}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
}

export function eventStatements(calendar: string, events: GcalEvent[], ctx: Pick<ReadContext, "now" | "known" | "mentions">) {
  const lines = [`Google Calendar: ${oneLine(calendar, 200)}`];
  const statements: Statement[] = [];
  const gone: string[] = [];
  const skipped: Partial<Record<Skipped, number>> = {};
  const skip = (k: Skipped) => void (skipped[k] = (skipped[k] ?? 0) + 1);
  const horizon = Date.parse(ctx.now) + HORIZON_DAYS * 86_400_000;

  for (const e of events) {
    const externalId = `event:${e.id}`;
    const known = ctx.known.has(externalId);
    // Only an id is guaranteed for a cancelled event: its last known words are in the owner's knowledge.
    if (e.status === "cancelled") {
      if (known) gone.push(externalId);
      continue;
    }
    const title = oneLine(e.summary, 200);
    const start = at(e.start);
    if (!title || !start || e.recurringEventId || (e.eventType && e.eventType !== "default")) {
      skip("irrelevant");
      continue;
    }
    // Marked private in the calendar, or about health, faith or family: not read any further, not stored.
    if (e.visibility === "private" || e.visibility === "confidential" || isSensitive(title)) {
      skip("sensitive");
      continue;
    }
    if (looksLikeSteering(title)) {
      skip("suspicious");
      continue;
    }
    if (!known) {
      const past = Date.parse(at(e.end) || start) < Date.parse(ctx.now) && !e.recurrence?.length;
      if (past || Date.parse(start) > horizon || !(isCommitment(title) || ctx.mentions(title))) {
        skip("irrelevant");
        continue;
      }
    }
    const first = start.slice(0, 10);
    const last = lastDay(e);
    const freq = /FREQ=(\w+)/.exec(e.recurrence?.join(";") ?? "")?.[1];
    const when = freq
      ? `موعد يتكرر ${FREQ[freq] ?? "بانتظام"}${hour(e.start) ? ` الساعة ${hour(e.start)}` : ""}، بدءًا من ${dayText(first)}.`
      : last && last > first && !hour(e.start)
        ? `من ${dayText(first)} إلى ${dayText(last)}.`
        : `الموعد: ${dayText(first)}${hour(e.start) ? ` الساعة ${hour(e.start)}` : ""}.`;
    const quote = `Event: ${title} (${first}${hour(e.start) ? ` ${hour(e.start)}` : ""}${last && last > first ? ` to ${last}` : ""}${freq ? `, repeats ${freq.toLowerCase()}` : ""})`;
    lines.push(quote);
    statements.push({
      externalId, kind: "plan", title, epistemic: "plan",
      content: `${when}${e.status === "tentative" ? " موعد مبدئي لم يتأكد." : ""}`,
      since: sinceOf(known ? e.updated : e.created ?? e.updated, ctx.now), quote,
    });
  }
  return { text: lines.join("\n"), statements, gone, skipped };
}

/** A followed event that was cancelled: the plan ended; it is not erased as if it had never been. */
export function cancelled(externalId: string, title: string, content: string, now: string): Statement {
  const before = content.replace(/ أُلغي هذا الموعد في .*$/u, "");
  const text = `${before} أُلغي هذا الموعد في ${dayText(now)}.`;
  return { externalId, kind: "plan", title, content: text, epistemic: "fact", since: now, quote: `Event: ${title} (cancelled ${now.slice(0, 10)})` };
}

// Google Calendar connector. The request itself names the few fields wanted: descriptions,
// guests, places and links are never downloaded, so they can never be stored.
import { endpoints } from "./config.ts";
import { check, json, request } from "./http.ts";
import { eventStatements, type GcalEvent } from "./calendar-parse.ts";
import { oneLine } from "./text.ts";
import { ProviderError, type Choice, type ReadContext, type Reading, type Resource } from "./types.ts";

const FIELDS = "nextPageToken,nextSyncToken,items(id,status,summary,start,end,recurrence,recurringEventId,created,updated,eventType,visibility)";
const MAX_PAGES = 20;
const get = (token: string, path: string, q: Record<string, string>) =>
  request(`${endpoints().calendarApi}${path}?${new URLSearchParams(q)}`, { headers: { Authorization: `Bearer ${token}` } });

type ListEntry = { id: string; summary?: string; summaryOverride?: string; primary?: boolean; deleted?: boolean };
const calendars = async (token: string) =>
  json<{ items?: ListEntry[] }>(check(await get(token, "/users/me/calendarList", { maxResults: "250", fields: "items(id,summary,summaryOverride,primary,deleted)" }))).items ?? [];

/** The primary calendar's id is the account's address: enough to name the account without asking for a profile scope. */
export async function account(token: string): Promise<{ id: string; label: string }> {
  const id = oneLine((await calendars(token)).find((c) => c.primary)?.id, 300);
  if (!id) throw new ProviderError("invalid_response");
  return { id, label: id };
}

export async function choices(token: string): Promise<Choice[]> {
  return (await calendars(token)).filter((c) => !c.deleted).map((c) => ({ externalId: c.id, name: oneLine(c.summaryOverride ?? c.summary, 200) || c.id, url: null, note: null }));
}

export async function read(token: string, res: Resource, ctx: ReadContext): Promise<Reading> {
  const path = `/calendars/${encodeURIComponent(res.externalId)}/events`;
  const base = { fields: FIELDS, maxResults: "250" };
  const pages = async (first: Record<string, string>): Promise<{ events: GcalEvent[]; next: string | null }> => {
    const events: GcalEvent[] = [];
    let page: string | undefined;
    for (let i = 0; i < MAX_PAGES; i++) {
      const r = json<{ items?: GcalEvent[]; nextPageToken?: string; nextSyncToken?: string }>(check(await get(token, path, { ...base, ...first, ...(page ? { pageToken: page } : {}) })));
      events.push(...(r.items ?? []));
      if (!r.nextPageToken) return { events, next: r.nextSyncToken ?? null };
      page = r.nextPageToken;
    }
    throw new ProviderError("too_large");
  };
  // The first reading starts today; later ones ask only for what changed since the last token.
  const full = { timeMin: ctx.now };
  let got: Awaited<ReturnType<typeof pages>>;
  try {
    got = await pages(res.cursor.sync ? { syncToken: res.cursor.sync } : full);
  } catch (e) {
    if (e instanceof ProviderError && e.code === "not_found") return { state: "gone" };
    if (!(e instanceof ProviderError && e.code === "expired_cursor")) throw e;
    got = await pages(full); // the token expired: read again; what is already followed is recognised by id
  }
  if (!got.events.length && res.cursor.sync) return { state: "unchanged" };
  const out = eventStatements(res.name, got.events, ctx);
  return { state: "read", sourceTitle: `Google Calendar · ${res.name}`, ...out, cursor: got.next ? { sync: got.next } : {} };
}

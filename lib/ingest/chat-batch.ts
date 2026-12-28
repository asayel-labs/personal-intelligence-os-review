import { maskSecrets, sha256Hex } from "./chatgpt.ts";
import { normalizeText } from "./file.ts";

/**
 * Batch import of chat conversations. Pure: shared by the browser (grouping, hashing for
 * resume) and the server (the same canonical text and hash, the same limits).
 *
 * The general intake limit (30 notes/uploads per hour) is unchanged. Chat imports have their own
 * bounds: ≤ 25 sources and ≤ 3.5 MB of text per request (under the 4.5 MB Server Action body
 * limit), ≤ 1,000 per hour and ≤ 3,000 per day per account (the daily bound is the storage bound). No model is called and no embedding is
 * made on import; extraction stays a separate, optional step that only creates proposals.
 */
export const CHAT_BATCH = {
  items: 25,
  chars: 3_500_000,
  perHour: 1_000,
  perDay: 3_000,
  /** Hashes checked per resume request. */
  hashes: 1_000,
} as const;

type Bounds = { items: number; chars: number; perHour: number; perDay: number };

export type ChatPart = { title: string; text: string };

/** The exact text the server stores for a part: secrets masked, then normalised like any intake. */
export function canonicalChatText(text: string): string {
  return normalizeText(maskSecrets(text).text);
}

/** SHA-256 of the stored text: the server's dedup key (sources unique per user and hash). */
export function chatPartHash(text: string): Promise<string> {
  return sha256Hex(canonicalChatText(text));
}

/** Groups parts in order into requests of ≤ CHAT_BATCH.items parts and ≤ CHAT_BATCH.chars characters. */
export function groupParts<T extends ChatPart>(parts: T[], max: Bounds = CHAT_BATCH): T[][] {
  const out: T[][] = [];
  let cur: T[] = [];
  let size = 0;
  for (const p of parts) {
    const n = p.text.length + p.title.length;
    if (cur.length && (cur.length >= max.items || size + n > max.chars)) {
      out.push(cur);
      cur = [];
      size = 0;
    }
    cur.push(p);
    size += n;
  }
  if (cur.length) out.push(cur);
  return out;
}

/** How many of `wanted` sources fit the hourly and daily chat bounds, given what was stored. */
export function chatCapacity(wanted: number, lastHour: number, lastDay: number, max: Bounds = CHAT_BATCH): number {
  return Math.max(0, Math.min(wanted, max.perHour - lastHour, max.perDay - lastDay));
}

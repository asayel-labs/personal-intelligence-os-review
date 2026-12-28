// One way out to a provider: fixed hosts, a deadline, a size limit, no foreign redirects, and
// errors reduced to stable codes. Provider text never reaches a log or a message.
import { ProviderError } from "./types.ts";

export type Reply = { status: number; headers: Headers; text: string };
type Options = { method?: "GET" | "POST" | "DELETE"; headers?: Record<string, string>; body?: string; maxBytes?: number; timeoutMs?: number };

const MAX_BYTES = 2_000_000;
const HOUR = 3_600_000;

async function read(res: Response, max: number): Promise<string> {
  if (Number(res.headers.get("content-length") ?? 0) > max) throw new ProviderError("too_large");
  const reader = res.body?.getReader();
  if (!reader) return "";
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel().catch(() => {});
      throw new ProviderError("too_large");
    }
    parts.push(value);
  }
  return Buffer.concat(parts).toString("utf8");
}

export async function request(url: string, o: Options = {}, hops = 0): Promise<Reply> {
  let res: Response;
  let text: string;
  try {
    res = await fetch(url, {
      method: o.method ?? "GET", body: o.body, redirect: "manual", cache: "no-store", signal: AbortSignal.timeout(o.timeoutMs ?? 10_000),
      headers: { "User-Agent": "personal-knowledge-connector", ...o.headers },
    });
    text = res.status === 304 || res.status === 204 ? "" : await read(res, o.maxBytes ?? MAX_BYTES);
  } catch (e) {
    if (e instanceof ProviderError) throw e;
    throw new ProviderError("unavailable");
  }
  // A renamed repository answers with a redirect. The token follows only to the same host.
  if ([301, 302, 307, 308].includes(res.status) && (o.method ?? "GET") === "GET" && hops < 2) {
    const next = URL.parse(res.headers.get("location") ?? "", url);
    if (next && next.origin === new URL(url).origin) return request(next.href, o, hops + 1);
    throw new ProviderError("invalid_response");
  }
  return { status: res.status, headers: res.headers, text };
}

/** When the provider said to come back: Retry-After, or GitHub's reset time; a minute when it did not say. */
export function retryAt(headers: Headers, now = Date.now()): string {
  const after = headers.get("retry-after");
  const seconds = after && /^\d+$/.test(after) ? Number(after) * 1000 : after ? Date.parse(after) - now : NaN;
  const reset = headers.get("x-ratelimit-remaining") === "0" ? Number(headers.get("x-ratelimit-reset")) * 1000 - now : NaN;
  const wait = [seconds, reset].find((n) => Number.isFinite(n) && n > 0) ?? 60_000;
  return new Date(now + Math.min(wait, 24 * HOUR)).toISOString();
}

const RATE = /rate ?limit|RATE_LIMIT_EXCEEDED|quotaExceeded/i;

/** Throws for anything but a success or an expected status. */
export function check(r: Reply, also: number[] = []): Reply {
  if ((r.status >= 200 && r.status < 300) || also.includes(r.status)) return r;
  if (r.status === 401) throw new ProviderError("reauth");
  const limited = r.status === 429 || (r.status === 403 && (r.headers.get("x-ratelimit-remaining") === "0" || r.headers.has("retry-after") || RATE.test(r.text)));
  if (limited) throw new ProviderError("rate_limited", retryAt(r.headers));
  if (r.status === 403) throw new ProviderError("forbidden");
  if (r.status === 404) throw new ProviderError("not_found");
  if (r.status === 410) throw new ProviderError("expired_cursor");
  throw new ProviderError(r.status >= 500 ? "unavailable" : "invalid_response");
}

export function json<T>(r: Reply): T {
  try {
    return JSON.parse(r.text) as T;
  } catch {
    throw new ProviderError("invalid_response");
  }
}

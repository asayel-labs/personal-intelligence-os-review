// GitHub connector: read-only calls to a few documented endpoints. No code, no issues, no people.
import { endpoints } from "./config.ts";
import { check, json, request, type Reply } from "./http.ts";
import { GITHUB_API_VERSION } from "./oauth.ts";
import { repoStatements, type GhMilestone, type GhRelease, type GhRepo } from "./github-parse.ts";
import { oneLine } from "./text.ts";
import { ProviderError, type Choice, type ReadContext, type Reading, type Resource } from "./types.ts";

const call = (token: string | null, path: string, etag?: string, raw = false) =>
  request(`${endpoints().githubApi}${path}`, {
    headers: {
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      Accept: raw ? "application/vnd.github.raw+json" : "application/vnd.github+json",
      "X-GitHub-Api-Version": GITHUB_API_VERSION,
      ...(etag ? { "If-None-Match": etag } : {}),
    },
  });

export async function account(token: string): Promise<{ id: string; label: string }> {
  const u = json<{ id: number; login: string }>(check(await call(token, "/user")));
  if (!u.id || !u.login) throw new ProviderError("invalid_response");
  return { id: String(u.id), label: oneLine(u.login, 100) };
}

/** Repositories the owner allowed when installing the app. */
export async function choices(token: string): Promise<Choice[]> {
  const { installations = [] } = json<{ installations?: { id: number }[] }>(check(await call(token, "/user/installations?per_page=100")));
  const out: Choice[] = [];
  for (const i of installations.slice(0, 10)) {
    for (let page = 1; page <= 3; page++) {
      const { repositories = [] } = json<{ repositories?: GhRepo[] }>(check(await call(token, `/user/installations/${i.id}/repositories?per_page=100&page=${page}`)));
      for (const r of repositories) out.push({ externalId: String(r.id), name: oneLine(r.full_name, 200), url: r.html_url ?? null, note: oneLine(r.description, 160) || null });
      if (repositories.length < 100) break;
    }
  }
  return out;
}

const PATHS = { repo: "", readme: "/readme", releases: "/releases?per_page=10", milestones: "/milestones?state=all&sort=due_on&direction=desc&per_page=50" } as const;
type Part = keyof typeof PATHS;

/** Conditional requests first (a 304 costs nothing); the parts are read whole only when one of them changed. */
export async function read(token: string | null, res: Resource, ctx: ReadContext): Promise<Reading> {
  const base = `/repos/${res.name.split("/").map(encodeURIComponent).join("/")}`;
  const parts = Object.keys(PATHS) as Part[];
  const replies: Partial<Record<Part, Reply>> = {};
  const get = async (p: Part, etag?: string) => {
    // No README, or a permission the owner did not give for milestones, is an answer, not a failure.
    const r = await call(token, base + PATHS[p], etag, p === "readme");
    try {
      replies[p] = check(r, p === "repo" ? [304] : [304, 404]);
    } catch (e) {
      const optional = p === "milestones" && e instanceof ProviderError && (e.code === "forbidden" || e.code === "expired_cursor");
      if (!optional) throw e;
      replies[p] = { ...r, status: 404 };
    }
  };
  try {
    for (const p of parts) await get(p, res.cursor[p]);
  } catch (e) {
    if (e instanceof ProviderError && e.code === "not_found") return { state: "gone" };
    throw e;
  }
  // A part that is still missing (404) carries no etag: it is no change either.
  const changed = (p: Part) => replies[p]!.status === 200 || (replies[p]!.status === 404 && Boolean(res.cursor[p]));
  if (!parts.some(changed)) return { state: "unchanged" };
  for (const p of parts) if (replies[p]!.status === 304) await get(p);

  const repo = json<GhRepo>(replies.repo!);
  if (String(repo.id) !== res.externalId) return { state: "gone" }; // the name now belongs to another repository
  const list = <T,>(p: Part): T[] => {
    if (replies[p]!.status !== 200) return [];
    const v = json<unknown>(replies[p]!);
    if (!Array.isArray(v)) throw new ProviderError("invalid_response");
    return v as T[];
  };
  const out = repoStatements({ repo, readme: replies.readme!.status === 200 ? replies.readme!.text : null, releases: list<GhRelease>("releases"), milestones: list<GhMilestone>("milestones") }, ctx.known, ctx.now);
  const cursor: Record<string, string> = {};
  for (const p of parts) {
    const etag = replies[p]!.status === 200 ? replies[p]!.headers.get("etag") : null;
    if (etag) cursor[p] = etag;
  }
  return { state: "read", name: oneLine(repo.full_name, 200), url: repo.html_url, sourceTitle: `GitHub · ${oneLine(repo.full_name, 200)}`, ...out, gone: [], cursor };
}

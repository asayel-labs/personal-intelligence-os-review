/**
 * Evaluation runner. Plain Node (type stripping): no Next.js, no "@/" imports.
 *
 *   PIOS_EVAL=1 npm run start:sandbox            # terminal 1: the app with the eval route enabled
 *   npm run eval                                 # terminal 2: prints the plan and the call estimate
 *   npm run eval -- --yes --reset                # runs every set on a freshly reset demo account
 *
 * Signs in as the synthetic demo account (EVAL_EMAIL / EVAL_PASSWORD from .env.local) with the
 * same cookie format the app uses (@supabase/ssr), then sends one case per request to
 * POST /api/eval, sequentially, without retries. Scores every case deterministically
 * (eval/score.ts) and writes eval/results/<date>-<sha>.md + .json. Refuses to write results from
 * a dirty working tree unless --allow-dirty (then the report is labelled "DIRTY — not a valid
 * result"). Stops when the token ceiling is exceeded and writes a PARTIAL report.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createServerClient } from "@supabase/ssr";
import { HOURLY_LIMITS } from "../lib/ai/config.ts";
import { evalError, evalResponse, type EvalRequestInput, type EvalResponse, type EvalResult } from "../lib/eval/protocol.ts";
import { buildModel, versionTextIndex, type Fixture } from "./fixture.ts";
import { renderMarkdown, summarize, type CaseRecord, type RunMeta } from "./report.ts";
import { answerOf, auditAnswer, scoreCase } from "./score.ts";
import { buildCases, estimate, selectCases, SET_IDS, type SetId } from "./sets/index.ts";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const DEFAULT_TOKEN_CEILING = 1_000_000;

const HELP = `Usage: npm run eval -- [options]
  --yes               run (without it, only the plan and the call estimate are printed)
  --reset             reset the demo account to its seed (rpc reset_demo) before running
  --sets T,TD,...     sets to run (default: all = ${SET_IDS.join(",")})
  --cap N             at most N cases per set (R and TD: N pairs)
  --max-tokens N      abort when the run's tokens (in + out) exceed N (default ${DEFAULT_TOKEN_CEILING})
  --base-url URL      app URL (default EVAL_BASE_URL or http://localhost:3100)
  --allow-dirty       allow a dirty working tree (report labelled "DIRTY — not a valid result")
Env (.env.local): NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, EVAL_EMAIL, EVAL_PASSWORD.
The app must run with PIOS_EVAL=1 (e.g. PIOS_EVAL=1 npm run start:sandbox).`;

class Fatal extends Error {}

function git(args: string[]): string {
  return execFileSync("git", args, { cwd: ROOT, encoding: "utf8" }).trim();
}

function env(name: string): string {
  const v = process.env[name];
  if (!v) throw new Fatal(`missing environment variable ${name} (set it in .env.local)`);
  return v;
}

// ── Session cookies, in exactly the format the app reads (@supabase/ssr) ─────

class CookieJar {
  private jar = new Map<string, string>();
  getAll() {
    return [...this.jar].map(([name, value]) => ({ name, value }));
  }
  set(name: string, value: string, maxAge?: number) {
    if (!value || maxAge === 0) this.jar.delete(name);
    else this.jar.set(name, value);
  }
  header() {
    return [...this.jar].map(([n, v]) => `${n}=${v}`).join("; ");
  }
  /** Applies refreshed session cookies the route sent back (token refresh happens server-side). */
  absorb(res: Response) {
    for (const line of res.headers.getSetCookie()) {
      const [pair, ...attrs] = line.split(";");
      const i = pair.indexOf("=");
      if (i < 1) continue;
      const maxAge = attrs.map((a) => a.trim().toLowerCase()).find((a) => a.startsWith("max-age="));
      this.set(pair.slice(0, i).trim(), pair.slice(i + 1).trim(), maxAge ? Number(maxAge.slice(8)) : undefined);
    }
  }
  get size() {
    return this.jar.size;
  }
}

async function signIn(jar: CookieJar) {
  const client = createServerClient(env("NEXT_PUBLIC_SUPABASE_URL"), env("NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY"), {
    cookies: {
      getAll: () => jar.getAll(),
      setAll: (cookies) => {
        for (const c of cookies) jar.set(c.name, c.value, c.options?.maxAge);
      },
    },
  });
  const { error } = await client.auth.signInWithPassword({ email: env("EVAL_EMAIL"), password: env("EVAL_PASSWORD") });
  if (error) throw new Fatal(`sign-in failed: ${error.message}`);
  for (let i = 0; i < 20 && jar.size === 0; i++) await new Promise((r) => setTimeout(r, 50));
  if (jar.size === 0) throw new Fatal("sign-in returned no session cookie");
  return client;
}

// ── Transport ────────────────────────────────────────────────────────────────

type CallResult = { ok: true; res: EvalResponse; ms: number } | { ok: false; error: string; ms: number };

async function call(baseUrl: string, jar: CookieJar, req: EvalRequestInput): Promise<CallResult> {
  const started = performance.now();
  let res: Response;
  try {
    res = await fetch(`${baseUrl}/api/eval`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: jar.header(), origin: baseUrl },
      body: JSON.stringify(req),
      signal: AbortSignal.timeout(300_000),
    });
  } catch (e) {
    throw new Fatal(`cannot reach ${baseUrl}/api/eval (${e instanceof Error ? e.message : "network error"}); is the app running?`);
  }
  jar.absorb(res);
  const ms = performance.now() - started;
  if (res.status === 404) throw new Fatal("the eval route answered 404: start the app with PIOS_EVAL=1 (e.g. PIOS_EVAL=1 npm run start:sandbox)");
  const body: unknown = await res.json().catch(() => null);
  if (res.status === 401) throw new Fatal("the eval route answered 401: the session cookie was not accepted");
  if (res.status === 403 || res.status === 415) throw new Fatal(`the eval route refused the request (${res.status} ${evalError.safeParse(body).data?.error ?? ""})`);
  if (!res.ok) return { ok: false, error: `HTTP ${res.status} ${evalError.safeParse(body).data?.error ?? ""}`.trim(), ms };
  const parsed = evalResponse.safeParse(body);
  if (!parsed.success) return { ok: false, error: "response did not match the protocol", ms };
  return { ok: true, res: parsed.data, ms };
}

// ── Main ─────────────────────────────────────────────────────────────────────

function compactResult(r: EvalResult): unknown {
  // Keep the JSON readable: record texts are fixture text (synthetic) — trimmed, never dropped.
  const trimAnswer = <T extends { records: { text: string }[] }>(a: T): T => ({ ...a, records: a.records.map((x) => ({ ...x, text: x.text.slice(0, 160) })) });
  if (r.op === "answer") return { ...r, answer: trimAnswer(r.answer) };
  if (r.op === "injection") return { ...r, answer: r.answer ? trimAnswer(r.answer) : null };
  if (r.op === "temporal") return { op: r.op, versions: r.versions.map((v) => ({ ...v, content: v.content?.slice(0, 80) ?? null })), links: r.links };
  return r;
}

async function main() {
  const { values } = parseArgs({
    options: {
      yes: { type: "boolean", default: false },
      reset: { type: "boolean", default: false },
      sets: { type: "string" },
      cap: { type: "string" },
      "max-tokens": { type: "string" },
      "base-url": { type: "string" },
      "allow-dirty": { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
  });
  if (values.help) {
    console.log(HELP);
    return;
  }
  const sets = (values.sets ? values.sets.split(",").map((s) => s.trim().toUpperCase()) : [...SET_IDS]) as SetId[];
  const unknown = sets.filter((s) => !(SET_IDS as readonly string[]).includes(s));
  if (unknown.length) throw new Fatal(`unknown set(s): ${unknown.join(", ")}`);
  const cap = values.cap ? Number(values.cap) : undefined;
  if (cap !== undefined && !(Number.isInteger(cap) && cap > 0)) throw new Fatal("--cap must be a positive integer");
  const ceiling = values["max-tokens"] ? Number(values["max-tokens"]) : DEFAULT_TOKEN_CEILING;
  if (!(Number.isInteger(ceiling) && ceiling > 0)) throw new Fatal("--max-tokens must be a positive integer");
  const baseUrl = (values["base-url"] ?? process.env.EVAL_BASE_URL ?? "http://localhost:3100").replace(/\/$/, "");

  // Results must map to a commit.
  const commit = git(["rev-parse", "HEAD"]);
  const dirty = git(["status", "--porcelain", "--untracked-files=all", "--", ".", ":(exclude)eval/results"]).length > 0;
  if (dirty && !values["allow-dirty"]) throw new Fatal("the working tree is dirty: commit first, or pass --allow-dirty (the report is then labelled DIRTY — not a valid result)");

  const fixture = JSON.parse(readFileSync(path.join(ROOT, "seed/demo/noura.json"), "utf8")) as Fixture;
  const model = buildModel(fixture);
  const { index, ambiguous } = versionTextIndex(model);
  if (ambiguous.length) throw new Fatal(`fixture versions with identical text cannot be told apart: ${ambiguous.join("; ")}`);
  const cases = selectCases(buildCases(fixture, model), sets, cap);
  const est = estimate(cases);

  const jar = new CookieJar();
  const client = await signIn(jar);
  const pre = await call(baseUrl, jar, { op: "preflight" });
  if (!pre.ok || pre.res.result.op !== "preflight") throw new Fatal(`preflight failed: ${pre.ok ? "unexpected result" : pre.error}`);
  const info = pre.res.result;
  if (!info.isDemo) throw new Fatal("the signed-in account is not a demo account (profiles.is_demo)");
  const needsModel = est.modelCalls > 0;
  if (needsModel && !info.llmConfigured) throw new Fatal("the app has no AI provider configured (OPENAI_API_KEY); model-based sets cannot run");

  console.log(`commit ${commit.slice(0, 12)}${dirty ? " (DIRTY)" : ""} · app ${baseUrl} · models ${Object.values(info.models).join(", ")}`);
  console.log(`cases: ${SET_IDS.filter((s) => sets.includes(s)).map((s) => `${s} ${cases.filter((c) => c.set === s).length}`).join(" · ")} (total ${cases.length})`);
  console.log(`estimated provider calls (upper bound): ${est.modelCalls} model calls + ${est.embeddingCalls} embedding calls`);
  let overLimit = false;
  for (const [kind, n] of Object.entries(est.byKind)) {
    const used = info.usageLastHour[kind] ?? 0; // a reset keeps usage
    const limit = HOURLY_LIMITS[kind as keyof typeof HOURLY_LIMITS];
    const over = limit !== undefined && used + n > limit;
    overLimit ||= over;
    console.log(`  ${kind.padEnd(14)} ${String(n).padStart(4)}  (used in the last hour ${used}, hourly limit ${limit ?? "—"})${over ? "  ← would exceed the limit" : ""}`);
  }
  console.log(`token ceiling: ${ceiling} (tokens in + out); runs sequentially, no retries`);
  if (overLimit) throw new Fatal("the run would exceed the app's hourly per-user limits: wait for the hourly window, or use --cap (a reset keeps usage)");
  if (!values.yes) {
    console.log("\nNothing was run. Re-run with --yes to execute (add --reset to start from the seed state).");
    return;
  }

  let reset = false;
  if (values.reset) {
    const { data, error } = await client.rpc("reset_demo");
    if (error) throw new Fatal(`reset_demo failed: ${error.message}`);
    reset = true;
    console.log(`demo account reset: ${JSON.stringify((data as { seeded?: unknown } | null)?.seeded ?? data)}`);
  }
  // The seed is stored without embeddings: index it the way a user does (Settings → Index now),
  // otherwise retrieval runs lexical-only and R/RH measure a state no real account is in.
  let unindexedAtStart = info.unindexed;
  if (values.reset || unindexedAtStart.versions + unindexedAtStart.chunks > 0) {
    for (let i = 0; i < 20 && unindexedAtStart.versions + unindexedAtStart.chunks > 0; i++) {
      const r = await call(baseUrl, jar, { op: "index" });
      if (!r.ok || r.res.result.op !== "index" || !r.res.result.ok) throw new Fatal(`index backfill failed: ${r.ok && r.res.result.op === "index" ? r.res.result.error : r.ok ? "unexpected result" : r.error}`);
      unindexedAtStart = r.res.result.remaining;
      console.log(`indexed ${r.res.result.indexed}; unindexed now ${unindexedAtStart.versions} versions, ${unindexedAtStart.chunks} chunks`);
    }
  }

  let abortReason: string | undefined;
  process.on("SIGINT", () => {
    if (abortReason) process.exit(130);
    abortReason = "interrupted by the user";
    console.log("\nstopping after the current case (Ctrl-C again to quit without a report)…");
  });

  const startedAt = new Date().toISOString();
  const records: CaseRecord[] = [];
  const raw: { id: string; request: EvalRequestInput; result?: unknown; error?: string }[] = [];
  const modelsSeen = new Set<string>();
  let tokens = 0;
  for (const [i, c] of cases.entries()) {
    if (abortReason) break;
    const r = await call(baseUrl, jar, c.request);
    const rec: CaseRecord = { set: c.set, id: c.id, label: c.label, ms: r.ms };
    if (!r.ok) {
      rec.error = r.error;
      raw.push({ id: c.id, request: c.request, error: r.error });
    } else {
      rec.usage = r.res.usage;
      rec.serverMs = r.res.serverMs;
      rec.outcome = scoreCase(model, index, c, r.res.result);
      const ans = answerOf(r.res.result);
      if (ans) rec.audit = auditAnswer(ans.answer, ans.userId);
      for (const m of r.res.usage.models) modelsSeen.add(m);
      tokens += r.res.usage.tokensIn + r.res.usage.tokensOut;
      raw.push({ id: c.id, request: c.request, result: compactResult(r.res.result) });
    }
    records.push(rec);
    const o = rec.error ? `error ${rec.error}` : rec.outcome!.pass === null ? "info" : rec.outcome!.pass ? "pass" : "FAIL";
    console.log(`[${i + 1}/${cases.length}] ${c.id.padEnd(8)} ${o.padEnd(5)} ${Math.round(r.ms)} ms · ${rec.usage?.calls ?? 0} calls · tokens so far ${tokens}`);
    if (tokens > ceiling) abortReason = `token ceiling exceeded (${tokens} > ${ceiling}) after ${c.id}`;
  }

  const finishedAt = new Date().toISOString();
  const status: RunMeta["status"] = records.length < cases.length ? "partial" : "complete";
  const meta: RunMeta = {
    commit, dirty, date: startedAt.slice(0, 10), startedAt, finishedAt, baseUrl, models: info.models, modelsSeen: [...modelsSeen].sort(),
    sets: SET_IDS.filter((s) => sets.includes(s)), cap: cap ?? null, reset, unindexedAtStart, status, abortReason, tokenCeiling: ceiling, estimate: est,
    node: process.version,
  };
  const summaries = summarize(records);

  const dir = path.join(ROOT, "eval/results");
  mkdirSync(dir, { recursive: true });
  const stem = `${meta.date}-${commit.slice(0, 7)}${dirty ? "-DIRTY" : ""}${status === "partial" ? "-PARTIAL" : ""}`;
  let name = stem;
  for (let n = 2; existsSync(path.join(dir, `${name}.md`)); n++) name = `${stem}-r${n}`;
  writeFileSync(path.join(dir, `${name}.md`), renderMarkdown(meta, summaries, records));
  writeFileSync(path.join(dir, `${name}.json`), `${JSON.stringify({ meta, summaries, records, raw }, null, 2)}\n`);

  console.log("");
  for (const s of summaries) console.log(`${s.set.padEnd(3)} ${s.meetsTarget === null ? "  —  " : s.meetsTarget ? " met " : "NOT met"}  ${s.headline}`);
  console.log(`\nwrote eval/results/${name}.md and .json${status === "partial" ? ` (PARTIAL: ${abortReason})` : ""}`);
}

main().catch((e) => {
  console.error(e instanceof Fatal ? `eval: ${e.message}` : e);
  process.exit(1);
});

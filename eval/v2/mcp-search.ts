// Search quality for outside AI tools, through the real database functions as an outside tool calls
// them. Local stack only; one synthetic account, removed at the end. No model, no cost.
//   node --experimental-strip-types eval/v2/mcp-search.ts <stack.env> [-v]
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";
import { searchArgs, searchInput } from "../../lib/external/format.ts";

type Q = [question: string, wanted: string[], how: string];
const set = JSON.parse(readFileSync(new URL("../sets/v2/mcp-retrieval.json", import.meta.url), "utf8")) as { items: [string, string, string, string][]; tuning: Q[]; heldout: Q[] };
const env = Object.fromEntries(readFileSync(process.argv[2], "utf8").split("\n").filter((l) => l.includes("=")).map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1).replace(/^"|"$/g, "")]));
if (!/^http:\/\/(127\.0\.0\.1|localhost):/.test(env.API_URL)) throw new Error("local stack only");
const make = (key: string) => createClient(env.API_URL, key, { auth: { persistSession: false } });
const admin = make(env.SERVICE_ROLE_KEY), owner = make(env.ANON_KEY), tool = make(env.ANON_KEY);
const must = <T>(r: { data: T; error: { message: string } | null }) => { if (r.error) throw new Error(r.error.message); return r.data; };
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const email = `mcp-eval-${Date.now().toString(36)}@pios.local`, password = randomBytes(12).toString("hex");
const { data: made, error } = await admin.auth.admin.createUser({ email, password, email_confirm: true });
if (error) throw error;
try {
  must(await owner.auth.signInWithPassword({ email, password }) as never);
  const keyOf = new Map<string, string>();
  for (const [key, kind, title, content] of set.items) keyOf.set((must(await owner.rpc("create_memory", { p_kind: kind, p_title: title, p_content: content })) as { memory_id: string }[])[0].memory_id, key);
  must(await owner.from("memories").update({ external_access: "shared" }).eq("ai_access", "allowed"));
  const who = { p_client_id: "eval", p_redirect_uri: "http://localhost/x", p_challenge: "a".repeat(43), p_resource: "http://localhost/api/mcp" };
  must(await owner.rpc("mcp_consent", { ...who, p_client_name: "Eval", p_client_host: "localhost", p_scopes: ["knowledge:read"], p_code_hash: sha("code" + email) }));
  must(await tool.rpc("mcp_exchange", { ...who, p_code_hash: sha("code" + email), p_access_hash: sha("a" + email), p_refresh_hash: sha("r" + email) }));
  for (const name of ["tuning", "heldout"] as const) {
    const by: Record<string, [found: number, offered: number, all: number]> = {};
    let empty = 0, none = 0;
    for (const [q, wanted, how] of set[name]) {
      const d = must(await tool.rpc("mcp_search", { p_token_hash: sha("a" + email), p_resource: who.p_resource, ...searchArgs(searchInput.parse({ query: q })) })) as { results: { id: string }[]; more?: { id: string }[]; error?: string };
      if (d.error) throw new Error(d.error);
      const top = d.results.slice(0, 5).map((r) => keyOf.get(r.id)!), more = (d.more ?? []).map((r) => keyOf.get(r.id)!);
      if (how === "none") { none++; if (!d.results.length) empty++; if (process.argv.includes("-v")) console.log(`  ${how} ${q} → ${top}`); continue; }
      const f = wanted.some((w) => top.includes(w)), o = f || wanted.some((w) => more.includes(w) || d.results.some((r) => keyOf.get(r.id) === w));
      const b = (by[how] ??= [0, 0, 0]); b[0] += +f; b[1] += +o; b[2]++;
      if (process.argv.includes("-v") && !f) console.log(`  ${how} ${q} → ${top.join(", ") || "(nothing)"}${o ? " · offered by title" : ""}`);
    }
    must(await admin.from("mcp_requests").delete().eq("user_id", made.user.id)); // the 60-a-minute limit is not what is measured
    const t = Object.values(by).reduce((a, b) => [a[0] + b[0], a[1] + b[1], a[2] + b[2]], [0, 0, 0]);
    console.log(`${name}: in the first five ${t[0]}/${t[2]} · found or offered by title ${t[1]}/${t[2]} · nothing returned for unanswerable ${empty}/${none} | ${Object.entries(by).map(([k, v]) => `${k} ${v[0]}/${v[2]}`).join(", ")}`);
  }
} finally {
  await admin.auth.admin.deleteUser(made.user.id);
}

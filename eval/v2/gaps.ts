// Free evaluation of Knowledge Blind Spots (V2_EVALUATION_PLAN §3): recall, precision, planted non-gaps,
// repeat runs. No model call, no database. Usage: node --experimental-strip-types eval/v2/gaps.ts [--held-out] [--json]
import { execSync } from "node:child_process";
import { findGaps } from "../../lib/gaps/engine.ts";
import { loadGold } from "../../lib/gaps/gold.ts";

const heldOut = process.argv.includes("--held-out");
const rows = loadGold().filter((p) => Boolean(p.heldOut) === heldOut).map((p) => {
  const all = findGaps(p.input);
  const hit = (e: { key: string; types: string[] }) => all.some((g) => g.item?.memoryId === p.idOf(e.key) && e.types.includes(g.type));
  const gold = [...p.gold.high, ...p.gold.medium];
  const planted = (g: (typeof all)[number]) => gold.some((e) => g.item?.memoryId === p.idOf(e.key) && e.types.includes(g.type));
  const bad = all.filter((g) => (g.item && p.gold.never.includes(p.keyOf(g.item.memoryId))) || (g.demand && p.gold.neverDemands.includes(g.demand.text)));
  const top = all.slice(0, 3);
  return {
    persona: p.key, asked: all.map((g) => `${g.type}:${g.item ? p.keyOf(g.item.memoryId) : "-"}`),
    high: `${p.gold.high.filter(hit).length}/${p.gold.high.length}`, missedHigh: p.gold.high.filter((e) => !hit(e)).map((e) => e.key),
    medium: `${p.gold.medium.filter(hit).length}/${p.gold.medium.length}`, missedMedium: p.gold.medium.filter((e) => !hit(e)).map((e) => e.key),
    precision: `${all.filter(planted).length}/${all.length}`, nonGapsAsked: bad.map((g) => p.keyOf(g.item!.memoryId)),
    topHigh: `${top.filter((g) => p.gold.high.some((e) => g.item?.memoryId === p.idOf(e.key) && e.types.includes(g.type))).length}/${top.length}`,
    repeatIdentical: JSON.stringify(findGaps(p.input)) === JSON.stringify(all),
  };
});
const sum = (k: "high" | "medium" | "precision") => rows.reduce((a, r) => { const [x, y] = r[k].split("/").map(Number); return [a[0] + x, a[1] + y]; }, [0, 0]).join("/");
let sha = "unknown";
try { sha = execSync("git rev-parse --short HEAD").toString().trim() + (execSync("git status --porcelain").toString().trim() ? "+changes" : ""); } catch {}
console.log(JSON.stringify({ sha, heldOut, modelCalls: 0, high: sum("high"), medium: sum("medium"), precision: sum("precision"), rows }, null, 2));

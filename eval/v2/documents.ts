// How much of an ordinary document the code reads. No AI, no database.
//   node --experimental-strip-types eval/v2/documents.ts
import { readFileSync } from "node:fs";
import { labelledLines } from "../../lib/connectors/document-parse.ts";
import { cleanText } from "../../lib/connectors/text.ts";

type Doc = { name: string; text: string; expect: [string, string][]; never: string[] };
const sets = JSON.parse(readFileSync(new URL("../sets/v2/documents.json", import.meta.url), "utf8")) as Record<string, Doc[]>;
for (const set of ["tuning", "heldout"]) {
  let want = 0, hit = 0, given = 0, right = 0, forbidden = 0;
  for (const d of sets[set]) {
    const { lines } = labelledLines(cleanText(d.text));
    const good = d.expect.filter(([part, kind]) => lines.some((l) => l.kind === kind && l.quote.includes(part)));
    const bad = lines.filter((l) => d.never.some((n) => l.quote.includes(n)));
    want += d.expect.length; hit += good.length; given += lines.length; forbidden += bad.length;
    right += lines.filter((l) => d.expect.some(([part, kind]) => l.kind === kind && l.quote.includes(part))).length;
    if (process.argv.includes("-v")) for (const x of [...d.expect.filter((e) => !good.includes(e)).map((e) => `missed ${e}`), ...lines.filter((l) => !d.expect.some(([p]) => l.quote.includes(p))).map((l) => `extra ${l.kind}: ${l.quote}`)]) console.log(`  [${set}] ${d.name}: ${x}`);
  }
  console.log(`${set}: found ${hit}/${want} · proposed ${given}, right ${right} · forbidden ${forbidden}`);
}

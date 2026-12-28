#!/usr/bin/env node
// Fixture privacy check (EVALUATION set M). Plain Node ESM, no dependencies.
//
//   node scripts/demo/check-fixture.mjs [files…]      (default: every seed/demo/*.json)
//
// Fails (exit 1) if any string in a demo fixture looks like contact data or a pointer to a real
// place on the web: e-mail addresses, phone numbers / long digit runs, URLs or bare domains, IBANs.
// Optional: PIOS_PRIVATE_TERMS="term1,term2" adds owner-specific terms (e.g. the owner's real name)
// to search for, case-insensitively. Keep that list in your environment only — never commit it.
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const DIR = path.join(ROOT, "seed/demo");

const DIGITS = "[0-9٠-٩۰-۹]"; // ASCII, Arabic-Indic and Extended Arabic-Indic digits
const PATTERNS = [
  ["email", /[^\s@]+@[^\s@]+\.[^\s@]{2,}/u],
  ["url", /\b(?:https?|ftp):\/\/|\bwww\./iu],
  ["domain", /\b[a-z0-9-]+\.(?:com|net|org|sa|io|ai|dev|app|co|me|info|edu|gov)\b/iu],
  ["phone or long number", new RegExp(`\\+?${DIGITS}(?:[\\s\\-().]*${DIGITS}){7,}`, "u")],
  ["iban", /\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/u],
];
// ISO timestamps / dates are structured fixture data, not phone numbers.
const ISO = /\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)?/g;
const privateTerms = (process.env.PIOS_PRIVATE_TERMS ?? "").split(",").map((t) => t.trim().toLowerCase()).filter(Boolean);

function* strings(value, where) {
  if (typeof value === "string") yield [where, value];
  else if (Array.isArray(value)) for (const [i, v] of value.entries()) yield* strings(v, `${where}[${i}]`);
  else if (value && typeof value === "object") for (const [k, v] of Object.entries(value)) {
    yield [`${where}.${k} (key)`, k];
    yield* strings(v, `${where}.${k}`);
  }
}

const files = process.argv.slice(2).length
  ? process.argv.slice(2)
  : readdirSync(DIR).filter((f) => f.endsWith(".json")).sort().map((f) => path.join(DIR, f));

let problems = 0, checked = 0;
for (const file of files) {
  const data = JSON.parse(readFileSync(file, "utf8"));
  for (const [where, s] of strings(data, "$")) {
    checked++;
    const plain = s.replace(ISO, " ");
    for (const [name, re] of PATTERNS) {
      const m = plain.match(re);
      if (m) { problems++; console.error(`${path.relative(ROOT, file)} ${where}: possible ${name}: ${JSON.stringify(m[0])}`); }
    }
    const lower = s.toLowerCase();
    for (const t of privateTerms) if (lower.includes(t)) { problems++; console.error(`${path.relative(ROOT, file)} ${where}: contains a private term`); }
  }
}
if (problems) {
  console.error(`fixture privacy check FAILED: ${problems} finding(s) in ${files.length} file(s)`);
  process.exit(1);
}
console.log(`fixture privacy check passed: ${checked} strings in ${files.length} file(s), 0 findings${privateTerms.length ? ` (incl. ${privateTerms.length} private term(s))` : ""}`);

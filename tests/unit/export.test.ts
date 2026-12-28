import { test } from "node:test";
import assert from "node:assert/strict";
import { crc32, zip } from "../../lib/export/zip.ts";
import { noteName, toObsidian } from "../../lib/export/markdown.ts";
import { execFileSync } from "node:child_process";
import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

test("crc32 known vector", () => {
  assert.equal(crc32(new TextEncoder().encode("123456789")), 0xcbf43926);
});

test("zip opens with the system unzip and round-trips UTF-8 names and content", () => {
  const dir = mkdtempSync(join(tmpdir(), "pios-zip-"));
  const file = join(dir, "x.zip");
  writeFileSync(file, zip([{ name: "مشروع التخرج.md", data: "# مشروع\nSupabase" }, { name: "b.md", data: "b" }]));
  const listing = execFileSync("unzip", ["-l", file], { encoding: "utf8" });
  assert.match(listing, /b\.md/);
  // Apple's unzip 6.00 ignores the UTF-8 name flag; ditto is what Finder uses.
  if (process.platform === "darwin") execFileSync("ditto", ["-x", "-k", file, dir]);
  else execFileSync("unzip", ["-q", "-o", file, "-d", dir]);
  assert.equal(readFileSync(join(dir, "مشروع التخرج.md"), "utf8"), "# مشروع\nSupabase");
  const t = execFileSync("unzip", ["-tq", file], { encoding: "utf8" });
  assert.match(t, /No errors/);
});

test("note names are wikilink-safe and unique", () => {
  const taken = new Set<string>();
  assert.equal(noteName("a/b: c [x]", "11111111-aaaa", taken), "a b c x");
  assert.equal(noteName("A B C X", "22222222-bbbb", new Set(["a b c x"])), "A B C X (22222222)");
});

test("obsidian export: frontmatter, current content, wikilinks to current titles, full history", () => {
  const files = toObsidian(
    [
      { id: "m1", kind: "project", status: "active", created_at: "2026-06-01T00:00:00Z" },
      { id: "m2", kind: "skill", status: "active", created_at: "2026-06-02T00:00:00Z" },
    ],
    [
      { id: "v1", memory_id: "m1", version_no: 1, title: "Stack", content: "Firebase", change_type: "create", change_reason: null, epistemic_status: "fact", valid_from: "2026-06-01T00:00:00Z", valid_to: null, sys_from: "2026-06-01T00:00:00Z", sys_to: "2026-09-01T00:00:00Z", retracted: false, redacted_at: null, origin: "user" },
      { id: "v2", memory_id: "m1", version_no: 2, title: "Stack", content: "Supabase", change_type: "update", change_reason: "pgvector", epistemic_status: "decision", valid_from: "2026-09-01T00:00:00Z", valid_to: null, sys_from: "2026-09-01T00:00:00Z", sys_to: null, retracted: false, redacted_at: null, origin: "user" },
      { id: "v3", memory_id: "m2", version_no: 1, title: "pgvector", content: "Vector search", change_type: "create", change_reason: null, epistemic_status: "fact", valid_from: "2026-06-02T00:00:00Z", valid_to: null, sys_from: "2026-06-02T00:00:00Z", sys_to: null, retracted: false, redacted_at: null, origin: "user" },
    ],
    [{ from_memory_id: "m1", to_memory_id: "m2", relation_type: "requires_skill", reason: "search", sys_to: null, valid_from: "2026-09-01T00:00:00Z", valid_to: null, classification: "user" }],
  );
  const stack = files.find((f) => f.name === "Stack.md")!;
  assert.match(stack.data, /^---\nid: "m1"/);
  assert.match(stack.data, /\nSupabase\n/);
  assert.match(stack.data, /- requires_skill \[\[pgvector\]\] — search/);
  assert.match(stack.data, /v1 · create .*superseded/);
  assert.match(stack.data, /reason: pgvector/);
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

/**
 * The app never reads stored originals back (no download, signed or public URL). A read is what
 * puts a copy in the Storage CDN, which can keep serving it to the owner's token for seconds after
 * deletion; without reads no cached copy ever exists. Text is extracted in memory before upload.
 */
function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : /\.(ts|tsx)$/.test(n) ? [p] : [];
  });
}

test("no app code downloads or links stored originals", () => {
  const offenders = ["app", "lib", "components"]
    .flatMap(files)
    .filter((f) => /\.storage\s*\.from\([^)]*\)\s*\.(download|createSignedUrl|createSignedUrls|getPublicUrl)\b/.test(readFileSync(f, "utf8")));
  assert.deepEqual(offenders, []);
});

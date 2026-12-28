/**
 * Deterministic word-level text diff (ARCHITECTURE §3.3). Pure module: no I/O, no AI.
 *
 * Tokens are runs of letters/marks/digits (so Arabic words keep their diacritics and tatweel),
 * runs of whitespace, or single other characters (punctuation, symbols). Whitespace is kept as
 * tokens, so joining all ops in order reproduces either input exactly (after NFC).
 *
 * Algorithm: common prefix/suffix trimming, then Myers' O(ND) shortest edit script over the
 * remaining tokens. Above `maxEdits` the diff falls back to "delete all / insert all" for the
 * differing middle, which keeps time and memory bounded for unrelated texts.
 */
export type DiffOpKind = "equal" | "insert" | "delete";
export type DiffOp = { op: DiffOpKind; text: string };
export type DiffStats = { insertedWords: number; deletedWords: number; coarse: boolean };
export type TextDiff = { ops: DiffOp[]; stats: DiffStats };

const TOKEN = /[\p{L}\p{M}\p{N}_]+|\s+|[^\p{L}\p{M}\p{N}_\s]/gu;
const WORD = /[\p{L}\p{N}]/u;
const SPACE = /^\s+$/u;

export function tokenize(text: string): string[] {
  return text.normalize("NFC").match(TOKEN) ?? [];
}

type Edit = { op: DiffOpKind; token: string };

/** Myers' shortest edit script. Returns null when more than `maxD` edits are needed. */
function myers(a: string[], b: string[], maxD: number): Edit[] | null {
  const n = a.length;
  const m = b.length;
  const max = n + m;
  const off = max + 1;
  const v = new Int32Array(2 * max + 3);
  const trace: Int32Array[] = [];
  const limit = Math.min(max, maxD);
  for (let d = 0; d <= limit; d++) {
    // Snapshot of V before step d, covering k ∈ [-(d+1), d+1].
    trace.push(v.slice(off - d - 1, off + d + 2));
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < n && y < m && a[x] === b[y]) {
        x++;
        y++;
      }
      v[off + k] = x;
      if (x >= n && y >= m) return backtrack(trace, a, b);
    }
  }
  return null;
}

function backtrack(trace: Int32Array[], a: string[], b: string[]): Edit[] {
  const edits: Edit[] = [];
  let x = a.length;
  let y = b.length;
  for (let d = trace.length - 1; d >= 0; d--) {
    const snap = trace[d];
    const at = (k: number) => snap[k + d + 1];
    const k = x - y;
    const prevK = k === -d || (k !== d && at(k - 1) < at(k + 1)) ? k + 1 : k - 1;
    const prevX = at(prevK);
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      edits.push({ op: "equal", token: a[x - 1] });
      x--;
      y--;
    }
    if (d > 0) {
      if (x === prevX) edits.push({ op: "insert", token: b[y - 1] });
      else edits.push({ op: "delete", token: a[x - 1] });
    }
    x = prevX;
    y = prevY;
  }
  return edits.reverse();
}

/**
 * Readability cleanup: whitespace that sits alone between two changes becomes part of the
 * change (deleted and re-inserted), so "a b" → "c d" reads as one replacement, not four.
 */
function absorbLoneSpaces(edits: Edit[]): Edit[] {
  const out: Edit[] = [];
  for (let i = 0; i < edits.length; i++) {
    const e = edits[i];
    const prev = edits[i - 1];
    const next = edits[i + 1];
    if (e.op === "equal" && SPACE.test(e.token) && prev && next && prev.op !== "equal" && next.op !== "equal") {
      out.push({ op: "delete", token: e.token }, { op: "insert", token: e.token });
    } else out.push(e);
  }
  return out;
}

/** Merge into runs; inside each change block, deletions come before insertions. */
function toRuns(edits: Edit[]): DiffOp[] {
  const ops: DiffOp[] = [];
  let del = "";
  let ins = "";
  const flush = () => {
    if (del) ops.push({ op: "delete", text: del });
    if (ins) ops.push({ op: "insert", text: ins });
    del = "";
    ins = "";
  };
  for (const e of edits) {
    if (e.op === "delete") del += e.token;
    else if (e.op === "insert") ins += e.token;
    else {
      flush();
      const last = ops[ops.length - 1];
      if (last?.op === "equal") last.text += e.token;
      else ops.push({ op: "equal", text: e.token });
    }
  }
  flush();
  return ops;
}

const countWords = (tokens: string[]) => tokens.filter((t) => WORD.test(t)).length;

export function diffWords(before: string, after: string, opts: { maxEdits?: number } = {}): TextDiff {
  const a = tokenize(before ?? "");
  const b = tokenize(after ?? "");
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let endA = a.length;
  let endB = b.length;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const midA = a.slice(start, endA);
  const midB = b.slice(start, endB);
  let middle = myers(midA, midB, opts.maxEdits ?? 1500);
  const coarse = middle === null;
  middle ??= [...midA.map((token) => ({ op: "delete" as const, token })), ...midB.map((token) => ({ op: "insert" as const, token }))];
  const edits: Edit[] = [
    ...a.slice(0, start).map((token) => ({ op: "equal" as const, token })),
    ...absorbLoneSpaces(middle),
    ...a.slice(endA).map((token) => ({ op: "equal" as const, token })),
  ];
  const ops = toRuns(edits);
  return {
    ops,
    stats: {
      insertedWords: countWords(edits.filter((e) => e.op === "insert").map((e) => e.token)),
      deletedWords: countWords(edits.filter((e) => e.op === "delete").map((e) => e.token)),
      coarse,
    },
  };
}

/** Reconstruct one side of a diff (used by tests and by callers that need either text). */
export function sideOf(ops: DiffOp[], side: "before" | "after"): string {
  const skip: DiffOpKind = side === "before" ? "insert" : "delete";
  return ops.filter((o) => o.op !== skip).map((o) => o.text).join("");
}

/** A side of a "before — now" view: unchanged context, changed text, or an elided stretch. */
export type Seg = { mark: "same" | "changed" | "gap"; text: string };

function keepWords(text: string, k: number, fromEnd: boolean): string {
  const toks = tokenize(text);
  let words = 0;
  if (fromEnd) {
    let i = toks.length;
    while (i > 0 && (words < k || SPACE.test(toks[i - 1]))) {
      if (WORD.test(toks[i - 1])) words++;
      if (words > k) break;
      i--;
    }
    return toks.slice(i).join("");
  }
  let i = 0;
  while (i < toks.length && (words < k || SPACE.test(toks[i]))) {
    if (WORD.test(toks[i])) words++;
    if (words > k) break;
    i++;
  }
  return toks.slice(0, i).join("");
}

/**
 * Only what changed: each side keeps its changed runs plus `context` words around them;
 * longer unchanged stretches become a gap. Nothing is paraphrased — every kept piece is verbatim.
 */
export function changedOnly(ops: DiffOp[], context = 6): { before: Seg[]; after: Seg[] } {
  const before: Seg[] = [];
  const after: Seg[] = [];
  const both = (s: Seg) => {
    before.push(s);
    after.push(s);
  };
  ops.forEach((o, i) => {
    if (o.op === "delete") before.push({ mark: "changed", text: o.text });
    else if (o.op === "insert") after.push({ mark: "changed", text: o.text });
    else {
      const first = i === 0;
      const last = i === ops.length - 1;
      const n = countWords(tokenize(o.text));
      if (first && last) both({ mark: "same", text: o.text });
      else if (first) {
        if (n > context) both({ mark: "gap", text: "…" });
        both({ mark: "same", text: keepWords(o.text, context, true) });
      } else if (last) {
        both({ mark: "same", text: keepWords(o.text, context, false) });
        if (n > context) both({ mark: "gap", text: "…" });
      } else if (n > context * 2) {
        both({ mark: "same", text: keepWords(o.text, context, false) });
        both({ mark: "gap", text: "…" });
        both({ mark: "same", text: keepWords(o.text, context, true) });
      } else both({ mark: "same", text: o.text });
    }
  });
  return { before, after };
}

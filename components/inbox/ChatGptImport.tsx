"use client";

import { useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/Button";
import { TextField } from "@/components/ui/Field";
import { Icon } from "@/components/ui/Icon";
import { importChatBatchAction, knownChatHashesAction, storedChatsAction } from "@/lib/ingest/actions";
import { conversationFiles } from "@/lib/ingest/chat-zip";
import { CHAT_BATCH, chatPartHash, groupParts } from "@/lib/ingest/chat-batch";
import {
  CHATGPT_MAX_BYTES,
  conversationKey,
  dedupKey,
  parseChatExport,
  sha256Hex,
  since,
  toSourceTexts,
  type Conversation,
} from "@/lib/ingest/chatgpt";
import type { Locale } from "@/lib/i18n/config";
import { fmt, fmtDay, type InboxLabels } from "./format";

/**
 * Import of a ChatGPT or Claude export, ZIP or JSON. A conversation that went on since the last
 * import brings only its new messages. The file is read and parsed in the browser; nothing is sent
 * until the owner selects conversations and presses import. Selected conversations are sent in
 * batches (≤ 25 parts per request) and stored as chat sources (no AI runs here). Before sending,
 * the content hashes are checked with the server, so a stopped or rate-limited import resumes from
 * any browser without re-sending what is stored; progress is also kept in this browser.
 */

type Item = Conversation & { idx: number; key: string; keyAll: string; dupOf: number | null };
type Status = { kind: "idle" | "parsing" | "importing" | "done" | "stopped" | "limited" | "error"; text?: string };

const SHOWN = 200;
const storeKey = (userId: string) => `pios.chatgpt-import.v1.${userId}`;

function loadDone(userId: string): Set<string> {
  try {
    const raw = localStorage.getItem(storeKey(userId));
    const arr: unknown = raw ? JSON.parse(raw) : [];
    return new Set(Array.isArray(arr) ? arr.filter((x): x is string => typeof x === "string") : []);
  } catch {
    return new Set();
  }
}

function saveDone(userId: string, done: Set<string>) {
  try {
    localStorage.setItem(storeKey(userId), JSON.stringify([...done]));
  } catch {
    // Storage full or blocked: the server-side content dedup still prevents duplicates.
  }
}

export function ChatGptImport({ locale, labels, userId }: { locale: Locale; labels: InboxLabels; userId: string }) {
  const L = labels.chatgpt;
  const [items, setItems] = useState<Item[]>([]);
  const [skipped, setSkipped] = useState(0);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [includeAssistant, setIncludeAssistant] = useState(false);
  const [filter, setFilter] = useState("");
  const [preview, setPreview] = useState<number | null>(null);
  const [done, setDone] = useState<Set<string>>(new Set());
  const [status, setStatus] = useState<Status>({ kind: "idle" });
  const [progress, setProgress] = useState({ n: 0, total: 0, ok: 0, dup: 0, failed: 0 });
  const stopRef = useRef(false);

  const keyOf = (it: Item) => (includeAssistant ? it.keyAll : it.key);
  const isDone = (it: Item) => done.has(keyOf(it));

  const visible = useMemo(() => {
    const q = filter.trim().toLowerCase();
    return q ? items.filter((it) => it.title.toLowerCase().includes(q)) : items;
  }, [items, filter]);

  async function onFile(file: File | null) {
    setItems([]);
    setSelected(new Set());
    setPreview(null);
    if (!file) return setStatus({ kind: "idle" });
    if (file.size > CHATGPT_MAX_BYTES) {
      return setStatus({ kind: "error", text: fmt(L.errors.too_large, { n: CHATGPT_MAX_BYTES / 1024 / 1024 }, locale) });
    }
    setStatus({ kind: "parsing" });
    let texts: string[] | null;
    try {
      const zip = (await file.slice(0, 2).text()) === "PK";
      texts = zip ? await conversationFiles(file, CHATGPT_MAX_BYTES) : [await file.text()];
    } catch {
      texts = null;
    }
    if (!texts) return setStatus({ kind: "error", text: L.errors.read });
    if (!texts.length) return setStatus({ kind: "error", text: L.errors.not_export });
    const r: { conversations: Conversation[]; skipped: number } = { conversations: [], skipped: 0 };
    for (const text of texts) {
      const one = parseChatExport(text);
      if (!one.ok) return setStatus({ kind: "error", text: L.errors[one.error] });
      r.conversations.push(...one.conversations);
      r.skipped += one.skipped;
    }

    const prior = loadDone(userId);
    const seen = new Map<string, number>();
    const next: Item[] = [];
    for (const [idx, c] of r.conversations.entries()) {
      const [key, keyAll] = await Promise.all([sha256Hex(dedupKey(c, false)), sha256Hex(dedupKey(c, true))]);
      const dupOf = seen.get(key) ?? null;
      if (dupOf === null) seen.set(key, idx);
      next.push({ ...c, idx, key, keyAll, dupOf });
    }
    setDone(prior);
    setItems(next);
    setSkipped(r.skipped);
    // Default selection: nothing sensitive, no in-file duplicate, nothing imported before.
    setSelected(new Set(next.filter((it) => it.sensitive.length === 0 && it.dupOf === null && !prior.has(it.key)).map((it) => it.idx)));
    setStatus({ kind: "idle" });
  }

  function toggle(idx: number, on: boolean) {
    setSelected((s) => {
      const n = new Set(s);
      if (on) n.add(idx);
      else n.delete(idx);
      return n;
    });
  }

  async function runImport() {
    const queue = items.filter((it) => selected.has(it.idx) && !isDone(it));
    if (queue.length === 0) return;
    stopRef.current = false;
    const p = { n: 0, total: queue.length, ok: 0, dup: 0, failed: 0 };
    setProgress({ ...p });
    setStatus({ kind: "importing" });
    const doneNow = new Set(done);

    // Every part with its content hash (the server's dedup key), so a resume — in this browser or
    // another — skips what is already stored without sending it again.
    type Part = { conv: number; title: string; text: string; hash: string };
    const parts: Part[] = [];
    const left = new Map<number, number>(); // conversation idx → parts not yet stored
    const failedConv = new Set<number>();
    const newConv = new Set<number>();
    const stored = await storedChatsAction().catch(() => null);
    // Without knowing what is stored, a conversation that went on would be kept twice.
    if (!stored?.ok) return setStatus({ kind: "error", text: L.errors.check });
    const same: number[] = [];
    for (const it of queue) {
      const texts = toSourceTexts(since(it, stored.until[conversationKey(it, includeAssistant)]), includeAssistant);
      left.set(it.idx, texts.length);
      if (!texts.length) same.push(it.idx);
      for (const t of texts) parts.push({ conv: it.idx, ...t, hash: await chatPartHash(t.text) });
    }
    const known = new Set<string>();
    for (let i = 0; i < parts.length; i += CHAT_BATCH.hashes) {
      try {
        const r = await knownChatHashesAction(parts.slice(i, i + CHAT_BATCH.hashes).map((x) => x.hash));
        for (const h of r.known) known.add(h);
      } catch {
        // Resume check unavailable: the server still dedups every part by hash.
      }
    }
    const finish = (conv: number) => {
      const it = items[conv];
      p.n++;
      if (failedConv.has(conv)) p.failed++;
      else {
        if (newConv.has(conv)) p.ok++;
        else p.dup++;
        doneNow.add(keyOf(it));
        toggle(conv, false);
      }
    };
    for (const conv of same) finish(conv);
    const settle = (part: Part, ok: boolean, isNew: boolean) => {
      if (!ok) failedConv.add(part.conv);
      if (isNew) newConv.add(part.conv);
      const n = (left.get(part.conv) ?? 1) - 1;
      left.set(part.conv, n);
      if (n === 0) finish(part.conv);
    };
    for (const part of parts.filter((x) => known.has(x.hash))) settle(part, true, false);
    saveDone(userId, doneNow);
    setDone(new Set(doneNow));
    setProgress({ ...p });

    for (const group of groupParts(parts.filter((x) => !known.has(x.hash)))) {
      if (stopRef.current) {
        setStatus({ kind: "stopped" });
        return;
      }
      let res: Awaited<ReturnType<typeof importChatBatchAction>>;
      try {
        res = await importChatBatchAction(group.map(({ title, text }) => ({ title, text })));
      } catch {
        res = { ok: false, error: "db" };
      }
      if (!res.ok && res.error === "rate_limited") {
        setStatus({ kind: "limited" });
        return;
      }
      let limited = false;
      group.forEach((part, i) => {
        const r = res.ok ? res.results[i] : null;
        if (r && !r.ok && r.error === "rate_limited") limited = true;
        else settle(part, Boolean(r?.ok), Boolean(r?.ok && !r.duplicate));
      });
      saveDone(userId, doneNow);
      setDone(new Set(doneNow));
      setProgress({ ...p });
      if (limited) {
        setStatus({ kind: "limited" });
        return;
      }
    }
    setStatus({ kind: "done" });
  }

  const importing = status.kind === "importing";
  const nSelected = items.filter((it) => selected.has(it.idx) && !isDone(it)).length;
  const previewItem = preview === null ? null : items[preview];
  const previewText = previewItem ? (toSourceTexts(previewItem, includeAssistant)[0]?.text ?? "") : "";

  return (
    <details className="ibx-import">
      <summary>
        <span className="ibx-import-title">{L.label}</span>
        <span className="label latin" lang="en">
          ChatGPT · Claude
        </span>
      </summary>
      <div className="ibx-import-body">
        <p className="field-hint">{L.intro}</p>
        <label className="ibx-drop" data-disabled={importing || undefined}>
          <Icon name="upload" />
          <span>
            <span className="ibx-drop-label">{L.fileLabel}</span>
            <span className="field-hint">{fmt(L.fileHint, { n: CHATGPT_MAX_BYTES / 1024 / 1024 }, locale)}</span>
          </span>
          <input
            type="file"
            accept=".json,.zip,application/json,application/zip"
            className="sr-only"
            disabled={importing}
            onChange={(e) => void onFile(e.target.files?.[0] ?? null)}
          />
        </label>

        <p className="ibx-import-status" role="status" aria-live="polite">
          {status.kind === "parsing" && L.parsing}
          {status.kind === "importing" && fmt(L.importing, { n: progress.n, total: progress.total }, locale)}
          {(status.kind === "done" || status.kind === "stopped" || status.kind === "limited") &&
            `${fmt(L.result, { ok: progress.ok, dup: progress.dup, failed: progress.failed }, locale)} ${
              status.kind === "limited" ? L.rateLimited : status.kind === "stopped" ? L.stopped : ""
            }`}
        </p>
        {status.kind === "error" && (
          <p className="field-error" role="alert">
            {status.text}
          </p>
        )}

        {items.length > 0 && (
          <>
            <p className="label">
              {fmt(L.found, { n: items.length, skipped }, locale)} · {fmt(L.selected, { n: nSelected }, locale)}
            </p>
            <label className="ibx-import-check">
              <input
                type="checkbox"
                checked={includeAssistant}
                disabled={importing}
                onChange={(e) => setIncludeAssistant(e.target.checked)}
              />
              <span>
                {L.includeAssistant}
                <span className="field-hint">{L.includeAssistantHint}</span>
              </span>
            </label>
            <TextField
              id="ibx-import-filter"
              label={L.filter}
              value={filter}
              onChange={(e) => setFilter(e.target.value)}
              autoComplete="off"
              disabled={importing}
            />
            <div className="ibx-import-bulk">
              <Button
                variant="quiet"
                disabled={importing}
                onClick={() => setSelected((s) => new Set([...s, ...visible.filter((it) => !isDone(it)).map((it) => it.idx)]))}
              >
                {L.selectVisible}
              </Button>
              <Button variant="quiet" disabled={importing} onClick={() => setSelected(new Set())}>
                {L.selectNone}
              </Button>
            </div>
            <ul className="ibx-import-list">
              {visible.slice(0, SHOWN).map((it) => {
                const prior = isDone(it);
                const id = `ibx-imp-${it.idx}`;
                return (
                  <li key={it.idx} data-done={prior || undefined}>
                    <input
                      id={id}
                      type="checkbox"
                      checked={selected.has(it.idx) && !prior}
                      disabled={importing || prior}
                      onChange={(e) => toggle(it.idx, e.target.checked)}
                    />
                    <label htmlFor={id}>
                      <bdi className="ibx-import-name">{it.title}</bdi>
                      <span className="field-hint">
                        {it.updated ? fmtDay(it.updated, locale) : "—"} · {fmt(L.userMsgs, { n: it.userCount }, locale)} ·{" "}
                        {fmt(L.assistantMsgs, { n: it.assistantCount }, locale)}
                      </span>
                      {(prior || it.dupOf !== null || it.sensitive.length > 0) && (
                        <span className="ibx-import-flags">
                          {prior && <span className="label">{L.flags.imported}</span>}
                          {it.dupOf !== null && <span className="label">{L.flags.duplicate}</span>}
                          {it.sensitive.length > 0 && (
                            <span className="label ibx-import-sensitive">
                              {L.flags.sensitive}: {it.sensitive.map((k) => L.sensitiveKinds[k]).join("، ")}
                            </span>
                          )}
                        </span>
                      )}
                    </label>
                    <Button variant="quiet" onClick={() => setPreview(preview === it.idx ? null : it.idx)} aria-expanded={preview === it.idx}>
                      {preview === it.idx ? L.closePreview : L.preview}
                    </Button>
                  </li>
                );
              })}
            </ul>
            {visible.length > SHOWN && <p className="field-hint">{fmt(L.showing, { n: SHOWN, total: visible.length }, locale)}</p>}

            {previewItem && (
              <section className="ibx-import-preview" aria-label={L.previewLabel}>
                <p className="label">{L.previewLabel}</p>
                <pre dir="auto">{previewText.slice(0, 3000)}{previewText.length > 3000 ? "\n…" : ""}</pre>
              </section>
            )}

            <div className="ibx-submit">
              {importing ? (
                <Button variant="line" onClick={() => (stopRef.current = true)}>
                  {L.stop}
                </Button>
              ) : (
                <Button variant="solid" disabled={nSelected === 0} onClick={() => void runImport()}>
                  {fmt(L.start, { n: nSelected }, locale)}
                </Button>
              )}
              <p className="field-hint">{L.note}</p>
            </div>
          </>
        )}
      </div>
    </details>
  );
}

"use client";

import Link from "next/link";
import { useEffect, useState, useTransition } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { Drawer } from "@/components/ui/Drawer";
import { Button } from "@/components/ui/Button";
import { TextArea, TextField } from "@/components/ui/Field";
import { EvidenceMark, type EvidenceKind } from "@/components/ui/State";
import { AnswerProse, type ProseLabels } from "@/components/evidence/AnswerProse";
import { ASSISTANT_EVENT, isAuthRoute } from "@/lib/nav";
import { askAction, searchAction, type SearchHit } from "@/lib/assistant/actions";
import type { AssistantAnswer, SourceRef } from "@/lib/assistant/answer";

export type AssistantLabels = ProseLabels & {
  title: string;
  label: string;
  placeholder: string;
  send: string;
  notConnected: string;
  evidenceTitle: string;
  close: string;
  tabs: { search: string; ask: string };
  searchLabel: string;
  searchPlaceholder: string;
  searchSubmit: string;
  pending: string;
  asOfNow: string;
  asOfRecorded: string;
  asOfValid: string;
  noResults: string;
  lexicalOnly: string;
  indexGap: string;
  indexLink: string;
  reused: string;
  abstain: string;
  retrievedOnly: string;
  failed: Record<string, string>;
  sources: string;
  searched: string;
  kinds: Record<string, string>;
  viaLink: string;
  viaEvidence: string;
};

type Mode = "search" | "ask";

/** Global assistant: opened from the header, any page (openAssistant), or ⌘K / Ctrl+K. Honors the page's time travel (?mode=&at=). */
export function AssistantDrawer({ labels: L, locale }: { labels: AssistantLabels; locale: string }) {
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<Mode>("ask");
  const [question, setQuestion] = useState("");
  const [query, setQuery] = useState("");
  const [answer, setAnswer] = useState<AssistantAnswer | { status: "invalid" } | null>(null);
  const [hits, setHits] = useState<HitsData | null>(null);
  const [conversationId, setConversationId] = useState<string | undefined>();
  const [pending, start] = useTransition();
  const params = useSearchParams();
  const authRoute = isAuthRoute(usePathname());
  const tt = { mode: params.get("mode") === "valid" ? ("valid" as const) : ("recorded" as const), at: params.get("at") ?? undefined };

  useEffect(() => {
    const onOpen = (e: Event) => {
      const q = (e as CustomEvent<{ question?: string }>).detail?.question;
      if (q) {
        setQuestion(q);
        setMode("ask");
      }
      setOpen(true);
    };
    const onKey = (e: KeyboardEvent) => {
      if (authRoute) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen((v) => !v);
      }
    };
    window.addEventListener(ASSISTANT_EVENT, onOpen);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener(ASSISTANT_EVENT, onOpen);
      window.removeEventListener("keydown", onKey);
    };
  }, [authRoute]);

  const asOfText = !tt.at ? L.asOfNow : `${tt.mode === "valid" ? L.asOfValid : L.asOfRecorded} ${tt.at}`;

  function ask(e: React.FormEvent) {
    e.preventDefault();
    start(async () => {
      const res = await askAction({ question, mode: tt.mode, at: tt.at, conversationId });
      setAnswer(res);
      if ("conversationId" in res && res.conversationId) setConversationId(res.conversationId);
    });
  }
  function runSearch(e: React.FormEvent) {
    e.preventDefault();
    start(async () => {
      const res = await searchAction({ query, mode: tt.mode, at: tt.at });
      setHits("hits" in res ? res : { hits: [], semantic: false, indexGap: 0, failed: res.status === "retrieval_failed" });
    });
  }

  // Signed-out auth pages: the assistant needs a session, so it is not offered there.
  if (authRoute) return null;

  return (
    <Drawer open={open} onClose={() => setOpen(false)} title={L.title} closeLabel={L.close}>
      <div className="assistant-tabs" role="tablist" aria-label={L.title}>
        {(["ask", "search"] as const).map((m) => (
          <button key={m} type="button" role="tab" aria-selected={mode === m} className="assistant-tab" onClick={() => setMode(m)}>
            {L.tabs[m]}
          </button>
        ))}
      </div>
      <p className="assistant-asof label">{asOfText}</p>

      {mode === "ask" ? (
        <form className="assistant-form" onSubmit={ask}>
          <TextArea
            id="assistant-q"
            label={L.label}
            placeholder={L.placeholder}
            value={question}
            onChange={(e) => setQuestion(e.target.value)}
            rows={3}
            maxLength={1000}
            dir="auto"
            autoFocus
          />
          <div>
            <Button type="submit" variant="solid" disabled={pending || question.trim().length < 2} aria-busy={pending || undefined}>
              {pending ? L.pending : L.send}
            </Button>
          </div>
        </form>
      ) : (
        <form className="assistant-form" onSubmit={runSearch} role="search">
          <TextField
            id="assistant-s"
            label={L.searchLabel}
            placeholder={L.searchPlaceholder}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            maxLength={300}
            dir="auto"
            autoFocus
          />
          <div>
            <Button type="submit" variant="line" disabled={pending || !query.trim()}>
              {pending ? L.pending : L.searchSubmit}
            </Button>
          </div>
        </form>
      )}

      <div aria-live="polite" className="assistant-result">
        {mode === "ask" && answer && <AnswerView answer={answer} L={L} locale={locale} />}
        {mode === "search" && hits && <Hits data={hits} L={L} locale={locale} />}
      </div>

      {mode === "ask" && !answer && (
        <details className="assistant-legend fold">
          <summary>{L.evidenceTitle}</summary>
          <ul>
            {(Object.keys(L.evidence) as EvidenceKind[]).map((k) => (
              <li key={k}>
                <EvidenceMark kind={k}>{L.evidence[k]}</EvidenceMark>
              </li>
            ))}
          </ul>
        </details>
      )}
    </Drawer>
  );
}

function hrefFor(locale: string, s: { type: string; memoryId: string | null; sourceId: string | null }) {
  if (s.memoryId) return `/${locale}/memories/${s.memoryId}`;
  if (s.sourceId) return `/${locale}/inbox?source=${s.sourceId}`;
  return null;
}

function AnswerView({ answer, L, locale }: { answer: AssistantAnswer | { status: "invalid" }; L: AssistantLabels; locale: string }) {
  switch (answer.status) {
    case "invalid":
      return <p className="field-error">{L.failed.invalid}</p>;
    case "failed":
      return <p className="field-error">{L.failed[answer.reason] ?? L.failed.upstream}</p>;
    case "retrieval_failed":
      return <p className="field-error">{L.failed.retrieval}</p>;
    case "no_evidence":
      // With part of the knowledge unindexed, an empty result is not evidence of absence.
      return answer.indexGap > 0 ? (
        <IndexGap n={answer.indexGap} L={L} locale={locale} />
      ) : (
        <p className="claim" data-kind="missing">
          <EvidenceMark kind="missing">{L.evidence.missing}</EvidenceMark> {L.abstain}
        </p>
      );
    case "ai_unavailable":
      return (
        <div>
          <p className="field-hint">{L.notConnected}</p>
          {answer.sources.length === 0 ? <p>{L.noResults}</p> : <SourceList title={L.retrievedOnly} sources={answer.sources} L={L} locale={locale} />}
        </div>
      );
    case "answered":
      return (
        <div>
          <AnswerProse claims={answer.claims} sources={answer.sources} locale={locale} labels={L} />
          <details className="assistant-searched">
            <summary>{L.searched.replace("{n}", String(answer.sources.length))}</summary>
            {answer.reused && <p className="field-hint">{L.reused}</p>}
            {answer.indexGap > 0 ? <IndexGap n={answer.indexGap} L={L} locale={locale} /> : !answer.semantic && <p className="field-hint">{L.lexicalOnly}</p>}
            <SourceList title={L.sources} sources={answer.sources} L={L} locale={locale} />
          </details>
        </div>
      );
  }
}

function IndexGap({ n, L, locale }: { n: number; L: AssistantLabels; locale: string }) {
  return (
    <p className="field-hint">
      {L.indexGap.replace("{n}", String(n))} <Link href={`/${locale}/settings#set-maint`}>{L.indexLink}</Link>
    </p>
  );
}

function SourceList({ title, sources, L, locale }: { title: string; sources: SourceRef[]; L: AssistantLabels; locale: string }) {
  return (
    <section className="assistant-sources">
      <h3 className="label">{title}</h3>
      <ul>
        {sources.map((s) => {
          const href = hrefFor(locale, s);
          return (
            <li key={`${s.type}:${s.id}`}>
              {href ? <Link href={href}>{s.title || "—"}</Link> : <span>{s.title || "—"}</span>}
              {s.via && (
                <span className="field-hint">
                  {" "}· {s.via.kind === "evidence" ? L.viaEvidence : L.viaLink}: <span dir="auto">{s.via.reason}</span>
                </span>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

type HitsData = { hits: SearchHit[]; semantic: boolean; indexGap: number; failed?: boolean };

function Hits({ data, L, locale }: { data: HitsData; L: AssistantLabels; locale: string }) {
  if (data.failed) return <p className="field-error">{L.failed.retrieval}</p>;
  if (data.hits.length === 0) return data.indexGap > 0 ? <IndexGap n={data.indexGap} L={L} locale={locale} /> : <p>{L.noResults}</p>;
  return (
    <div>
      <ul className="search-hits">
        {data.hits.map((h) => {
          const href = hrefFor(locale, h);
          return (
            <li key={`${h.type}:${h.id}`}>
              {href ? (
                <Link href={href} className="search-hit-title" dir="auto">
                  {h.title || "—"}
                </Link>
              ) : (
                <span dir="auto">{h.title}</span>
              )}
              <p className="search-hit-meta">
                <span>{h.kind ? (L.kinds[h.kind] ?? h.kind) : L.kinds.source}</span>
                {h.via && <span>{h.via.kind === "evidence" ? L.viaEvidence : L.viaLink}</span>}
              </p>
              <p className="search-hit-snippet" dir="auto">
                {h.snippet}
              </p>
            </li>
          );
        })}
      </ul>
      {data.indexGap > 0 ? <IndexGap n={data.indexGap} L={L} locale={locale} /> : !data.semantic && <p className="field-hint">{L.lexicalOnly}</p>}
    </div>
  );
}

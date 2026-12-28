# Architecture diagram

![System architecture](architecture.svg)

The diagrams below render on GitHub (Mermaid).

## 1. System

```mermaid
flowchart LR
  subgraph Browser["Browser · Arabic RTL default, English"]
    UI["Today · Living Brain · Memory Evolution<br/>Council Room · Dream · Inbox · Settings<br/>Assistant drawer · Evidence panel"]
  end
  subgraph Vercel["Vercel · Next.js 16 App Router (server)"]
    SA["Server actions & route handlers"]
    MEM["lib/memory<br/>versions · as-of · diff · conflicts"]
    RET["lib/retrieval<br/>hybrid search + graph expansion"]
    EVI["lib/evidence<br/>claims · citation integrity"]
    COU["lib/council · lib/dream<br/>bounded, persisted per step"]
    ING["lib/ingest<br/>text · txt · md · pdf → chunks"]
    AI["lib/ai (server-only)<br/>zod output · timeout · max_tokens · usage log"]
  end
  subgraph Supabase
    PG[("Postgres + pgvector<br/>RLS on every table")]
    AUTH["Auth (email)"]
    ST["Storage · private bucket<br/>originals write-only"]
  end
  OAI["OpenAI API<br/>reasoning · fast · judge · embeddings"]

  UI -- HTTPS --> SA
  SA --> MEM & RET & EVI & COU & ING
  MEM & RET & EVI & COU & ING -- "user JWT (RLS applies)" --> PG
  SA --> AUTH
  ING --> ST
  COU & ING & EVI & RET --> AI
  AI -- "server-side key" --> OAI
```

No service-role key exists in the app: every query runs as the signed-in user, so Row Level Security decides what each request can see. The few operations that must cross that line (approving a proposal, deleting an account, resetting the demo) are `SECURITY DEFINER` functions with a written justification, `EXECUTE` limited to `authenticated`, and every statement scoped to `auth.uid()`.

## 2. Knowledge lifecycle (one foundation for every feature)

```mermaid
flowchart TB
  S["Source (paste or file)<br/>stored at once, no approval"] --> C["Chunks + embeddings"]
  C --> X["Extraction (fast model, no tools,<br/>text wrapped as untrusted data)"]
  X --> V{"Quote gate:<br/>every quote verbatim in its chunk"}
  V -- fails --> D["dropped"]
  V -- passes --> P["Proposals in one review batch"]
  P --> R{"User reviews the batch<br/>(one screen, one action)"}
  R -- reject --> RJ["rejected (kept as record)"]
  R -- approve / edit --> M["Memory version<br/>append-only · valid time ≠ record time"]
  M --> L["Links (typed, with reason)<br/>Evidence (verbatim quotes)"]
  M --> K["Conflict check on write<br/>logical · temporal · decision · goal tension"]
  L --> Q["Retrieval as of t<br/>(SQL-level filters on versions, links, evidence, chunks)"]
  Q --> A["Answer = typed claims<br/>fact · inference · assumption · conflict · outdated · missing · uncertain"]
  A --> L1["Layer 1: citation integrity<br/>exists · owned · visible at t · verbatim"]
  L1 --> L2["Layer 2: AI support check<br/>labelled as AI-checked"]
```

## 3. Time model

```mermaid
flowchart LR
  subgraph Valid["Valid time — when it was true in the world"]
    VF["valid_from"] --> VT["valid_to (open = still true)"]
  end
  subgraph Record["Record time — when the system knew it"]
    RF["recorded_at / sys_from"] --> RS["superseded_at / sys_to"]
  end
  Q1["As recorded on t:<br/>what did I know then?"] --> Record
  Q2["As valid on t:<br/>what was true then, as known now?"] --> Valid
```

Historical queries never see anything recorded after `t` — versions, links, evidence, chunks and derived outputs are each filtered by their own record time.

## 4. Bounded AI workflows

```mermaid
sequenceDiagram
  participant U as User
  participant App as Next.js server
  participant DB as Postgres
  participant M as OpenAI
  U->>App: Council question
  App->>DB: create session (lease, step 0)
  loop 6 steps, ≤ 10 model calls in total
    App->>M: structured call (timeout, max_tokens)
    M-->>App: zod-validated output
    App->>DB: persist turn + citations (resumable per step)
  end
  App->>DB: synthesis → decision proposal (pending)
  U->>App: approve (optionally edited)
  App->>DB: decision memory version + evidence
```

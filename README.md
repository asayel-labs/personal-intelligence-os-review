# Personal Intelligence OS

**A personal memory that knows *when* it knew things.** It shows what you believed in August, what changed, why, and what evidence moved you.

The interface is Arabic, right to left. The code is here to read and to [run yourself](#run-it-locally).

| Today | Living Brain |
|---|---|
| ![Today](docs/images/today.jpg) | ![Living Brain](docs/images/brain.jpg) |
| **What changed in me** | **Inbox** |
| ![Evolution](docs/images/evolution.jpg) | ![Inbox](docs/images/inbox.jpg) |
| **Council of Minds** | **Dream** |
| ![Council of Minds](docs/images/council.jpg) | ![Dream](docs/images/dream.jpg) |

_Screens show the synthetic demo persona "Noura"._

## The problem

Notes apps keep the latest text and lose how you got there. AI assistants remember fragments, overwrite them silently, and cannot say what they are based on. So two questions go unanswered: *what did I know then?* and *why did I change my mind?*

This system treats personal knowledge as history. Nothing is overwritten, every claim points to its evidence, and AI may suggest but never decides.

## Main features

| Surface | What it does |
|---|---|
| **Today** (اليوم) | What changed, what waits for a decision, one useful question |
| **Living Brain** (العقل الحي) | A graph of people, projects, goals and decisions. Each link has a type, a reason and a history |
| **Evolution** (تحوّلاتي) | The story of real changes, by period. Corrections and rewordings are kept apart. Any two moments can be compared |
| **Blind Spots** (ما لم أعرفه بعد) | A few questions about what is missing or out of date, each with the reason it is asked |
| **Council** (مجلس العقول) | Several advisors examine a decision from its evidence, disagree, and conclude. The owner decides |
| **Dream** (الحلم) | A review on demand: duplicates, conflicts, hidden links, stale decisions |
| **Inbox** (صندوق الوارد) | The one place where suggestions are approved, edited or rejected |
| **Assistant** (⌘K) | Answers as typed claims with verbatim quotes. It abstains when evidence is missing |
| **Integrations** | Claude and ChatGPT read what was shared and suggest new knowledge, over MCP |

## Architecture

```mermaid
flowchart LR
  U["Browser<br/>Arabic, RTL"]
  X["Claude · ChatGPT"]
  subgraph V["Vercel · Next.js 16 (server)"]
    A["Server actions"]
    M["/api/mcp + OAuth 2.1"]
    K["Knowledge core<br/>memory · retrieval · evidence"]
    R["Rule engines, no AI<br/>evolution · gaps · reconcile"]
    W["Bounded AI workflows<br/>assistant · council · dream · extraction"]
    G["lib/ai<br/>budget · privacy guard · schema"]
  end
  subgraph S["Supabase"]
    P[("Postgres + pgvector<br/>RLS on every table")]
    T["Auth · private Storage"]
  end
  O["OpenAI API"]
  U --> A
  X -- "scoped token" --> M
  A --> K & R & W
  M --> P
  K & R -- "the user's own session" --> P
  A --> T
  W --> K
  W --> G --> O
```

- **One knowledge foundation.** Every feature reads and writes the same memories, versions, links and evidence.
- **The database enforces the rules.** Append-only history, ownership and approval live in Postgres functions, triggers and policies, so an application bug cannot skip them.
- **No service-role key in the app.** Every query runs as the signed-in user.

More diagrams: [`docs/ARCHITECTURE_DIAGRAM.md`](docs/ARCHITECTURE_DIAGRAM.md).

## The life of a piece of knowledge

```mermaid
flowchart LR
  I["Received<br/>text · file · chat export · Claude / ChatGPT"] --> C["Checked by code<br/>verbatim quote · duplicates · hostile text"]
  C --> Q["Proposal"]
  Q --> D{"Owner decides"}
  D -- reject --> N["Kept as rejected,<br/>not suggested again"]
  D -- approve / edit --> V["New version<br/>with evidence"]
  V --> L["Links and<br/>conflict check"]
  L --> F["Inference<br/>evolution · questions · council · dream"]
  F -- "suggestions" --> Q
```

What you write yourself is stored at once. What a model or an outside tool concludes always waits for you.

## Memory and history

Each version carries **two clocks**:

- **Valid time:** when it was true in the world.
- **Record time:** when the system learned it.

"The deadline was always 8 December, but until August I believed it was the 15th" is therefore a fact the system can hold. A change is an *update*, a *correction* or a *retraction*, with a reason. Questions about the past are filtered inside SQL, so an answer "as of August" cannot see anything recorded later.

Deleting is real deletion: versions, embeddings, quotes, links, files and messages that cite the item.

## MCP and two-way integration

`/api/mcp` is a remote MCP server with OAuth 2.1 and PKCE.

| Direction | Tools | Guard |
|---|---|---|
| Out: the assistant reads | `search`, `fetch`, `changes` | Only items the owner shared; every reading is logged |
| In: the assistant suggests | `propose_knowledge` | Separate permission; lands in the Inbox as a proposal with the quote |

Tokens are stored as hashes, are bound to one resource, and stop working at once when access is ended. Readers for GitHub, Google Calendar and Google Drive exist in the code but are **postponed**: they were tested against a simulator only and are not enabled in production.

## Code first, AI when needed

A model is called only when rules cannot do the work.

| Done by code | Done by a model |
|---|---|
| Evolution story, question detection, comparison, exact duplicates, imports, quote checks, permissions | Extraction from free text, answers, semantic conflicts, council, dream |

With AI switched off, everything except the right-hand column still works. Every call site was reviewed for whether it needs a model at all.

## Cost and performance

- **Three model tiers:** reasoning for answers, a smaller one for extraction and review, the smallest for support checks.
- **Reuse:** the same question on the same evidence returns the checked answer without a call. An unchanged brain makes a second Dream free of calls.
- **Small context:** at most 8 retrieved items per answer, never the whole memory.
- **Limits checked before every call:** cost per call, day and month, tokens, and calls per hour, for each account. The shared demo account has its own cap of $5 a month. An unreadable limit stops spending. In production only listed accounts may use AI at all.
- **Measured:** assistant cost fell 61% on the same seven questions ($0.392 → $0.152). The light council uses 4 calls instead of 10 and costs 54% of the full one (one question).
- Pages stream from the server. The 3D scenes load separately and respect reduced motion.

## Security, privacy and isolation

- Row Level Security on every table, tested with two users, plus same-owner foreign keys.
- An item marked *private* never reaches a model or an outside tool. A last guard checks the exact outgoing text.
- Documents and tool messages are untrusted data: wrapped, with no tools for the model that reads them, and validated output.
- Export and account deletion ask for the password again; the database checks this too.
- The demo account is separate, holds only synthetic data, cannot connect assistants, and can be reset.

Controls and known limits: [`SECURITY.md`](SECURITY.md).

## Test results

Local results (2026-12-26), synthetic data:

| Check | Result |
|---|---|
| Types, lint, production build | clean |
| Unit tests | 497 / 497 |
| Database: isolation, history, approval, deletion, MCP access | 643 assertions on PostgreSQL 16 and on 17, all pass |
| Browser suites on a local stack, **simulated** AI and accounts | 283 / 283 checks, 0 accessibility findings |
| `npm audit --omit=dev` | 0 vulnerabilities |

Live checks on a **deployed copy** with a synthetic demo account (2026-12-26), real model calls, $0.22 in total:

| Check | Result |
|---|---|
| Isolation: 28 tables, exact ids of another account, writes, database functions, MCP | nothing visible, everything refused |
| 12 screens on desktop and mobile | load, no page errors, no sideways scroll |
| Assistant | answered a changed deadline from its sources; said that a missing salary is not recorded |
| Light council, Dream | completed; no knowledge changed without approval |
| Inbox | one suggestion approved into a new version, one rejected |

Evaluation with **real model calls** (2026-12-02 to 12-04):

| Set | Result |
|---|---|
| Questions about the past | 15 / 15 |
| Leaks from the future | 0 in 5 probes |
| Abstains without evidence | 10 / 10 |
| Citations valid | 41 / 41 |
| Prompt injection in documents | 0 of 10 followed |
| Retrieval recall@5 | 0.88 with the graph, 0.69 without |
| Practical conflicts (tensions) | 5 / 8, **target of 7 not met** |

These are small synthetic sets, not a benchmark. Methods and failures: [`docs/EVALUATION.md`](docs/EVALUATION.md).

## Technology, and why

| Choice | Reason |
|---|---|
| Next.js 16, React 19, strict TypeScript | One codebase for interface and server, with streaming |
| Supabase: Postgres, Auth, Storage | Row security, transactions and history in one place |
| pgvector + full-text search | Meaning, words and graph in one query; no second database |
| OpenAI API behind one module | A single point for budget, privacy and schema checks |
| Official MCP server SDK | An open standard instead of one integration per assistant |
| zod · three.js | Validation at every boundary · the 3D scenes |

Eleven runtime dependencies. No agent framework, queue or extra database.

## Run it locally

Needs Node 20.9 or newer and a Supabase project (hosted, or local with the Supabase CLI).

```bash
npm ci
cp .env.example .env.local      # fill in; never commit it
npm run build && npm start      # http://localhost:3000
```

Apply `supabase/migrations/` to the project first. Without `OPENAI_API_KEY` and `PIOS_AI_MODE=openai`, the app runs without AI.

| Command | Checks |
|---|---|
| `npm run check` | lint, types, build |
| `npm test` | unit tests |
| `npm run db:test` | database tests on a local PostgreSQL 16 or 17 |
| `node tests/e2e/<name>-v2.mjs` | one browser suite; usage is at the top of each file |
| `npm run test:e2e` | the other browser suites; needs Playwright, which is not a dependency |
| `npm run eval` | evaluation with real model calls (costs money) |

## Repository

```
app/          routes, server handlers, styles
components/   interface, one folder per surface
lib/          memory · retrieval · evidence · evolution · gaps · council · dream · ingest · external (MCP) · ai
supabase/     migrations, rollbacks, database tests
tests/        unit, browser, remote isolation
eval/         sets and scoring
seed/demo/    the synthetic persona
docs/         diagrams, evaluation, knowledge-pack format
```

## Limits and postponed work

- The interface is Arabic only. English strings exist but are not served.
- GitHub, Google Calendar, Google Drive and Gmail are postponed.
- With the live system, Claude has completed the whole cycle: read, suggest, approval, read again. ChatGPT has searched and suggested, and its suggestion was approved; reading that item back through ChatGPT is not recorded yet.
- Outside search matches words, not meaning.
- Finding practical tensions between plans is the weakest AI result (5 / 8).
- One AI provider, and no second sign-in factor.
- Deleted data may remain in the providers' backups until they expire.

## Credits

- 3D people: [Microsoft Rocketbox Avatar Library](https://github.com/microsoft/Microsoft-Rocketbox), MIT ([license](public/models/people/LICENSE.txt)).
- Fonts: IBM Plex, Noto Naskh Arabic, Instrument Serif and Archivo, SIL Open Font License 1.1 ([details](app/fonts/README.md)). The screenshots above were taken with a different, licensed typeface that is not included here.

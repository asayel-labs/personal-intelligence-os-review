# Knowledge pack format (`pios-knowledge-pack` v1)

A knowledge pack is a JSON file of knowledge **the owner has already reviewed and approved**. It is imported from the Inbox ("استيراد معرفة معتمدة") with **no model call** (zero tokens): parsed and previewed in the browser, validated again on the server, then written through `lib/memory`. Code: `lib/import/knowledge-pack.ts` (pure), `lib/memory/pack-import.ts` (writes), `lib/import/actions.ts` (action). Tests: `tests/unit/knowledge-pack.test.ts`, `tests/e2e/pack-smoke.cjs`.

## What is kept

| Need | Where it lands |
|---|---|
| Source | the pack is stored as one text source (deterministic rendering); every stored state has `source_id` and a verbatim evidence quote from it; per-item `sources` refs are listed in the rendering |
| Information date | `valid_from` / `valid_to` of each state (item date, else the pack's `information_date`) |
| Approval date | `change_reason` of each state ("approved by the owner on …"); record time is the import time and is never backdated |
| Kind | `memories.kind` (incl. interest, preference, lesson) |
| Approval status | `approved` items are written by the import action; `needs_review` items become proposals in one review batch |
| Fact vs approved inference | `epistemic`: `fact` for the owner's own statements, `inference` for approved inferences (stored as its own status, labelled "استنتاج معتمد") |
| Relations | `links` → memory links; `inferred: true` → classification `inferred` and the reason says "Approved inference (not a cause)" |
| Tensions | `tensions` → open conflicts (`contradicts`, kind `goal_tension` by default, detected_by `user`), labelled "approved inference, not a confirmed contradiction" — for review, never resolved automatically |
| Evolution | `history` (oldest first) → `create` then one `update`/`correct` version per later state; earlier periods are closed and carried by the bitemporal model |

## Rules
- `status: "draft"` → nothing is written directly; every item becomes a proposal. Use it for material that still has open questions or conflicting dates.
- An approved pack needs `approved_at`. Every item needs a date (its own `valid_from` or the pack's `information_date`).
- An absent answer is not a negation: leave the item out rather than writing "no".
- Secret-looking strings (API keys, tokens) are masked before anything is stored; e-mails, phone and ID numbers are flagged in the preview.
- Zero tokens end to end: no model call and **no embedding** at import. Imported items are found by keyword search at once; semantic search finds them after "index" in Settings → maintenance (one embedding pass over unindexed items, within the spend limits).
- The import result counts only tensions it newly opened; tensions recorded by an earlier import (any status) are reported as "already recorded" and never reopened.
- Importing the same pack again is safe: it finds the stored source by content hash, continues from the states already stored, and adds no duplicate links, conflicts, evidence or batches. Tensions that touch an item under review are flagged on a later import, once both items exist.
- Limits: 900 KB of JSON, 300 items, 10 history states per item, 600 links, 100 tensions; 10 pack imports per hour.
- Proposals (items under review) carry the current state; their earlier states stay quoted in the source text.

## Example (synthetic persona)

```json
{
  "format": "pios-knowledge-pack",
  "version": 1,
  "title": "ملف نورة المعرفي",
  "status": "approved",
  "approved_at": "2026-11-20",
  "information_date": "2026-11-18",
  "sources": [{ "ref": "q", "title": "استبيان المعرفة الشخصية", "kind": "questionnaire", "date": "2026-11-18" }],
  "items": [
    { "ref": "int-1", "kind": "interest", "title": "الزراعة الذكية", "content": "أهتم بأنظمة الري الذكي.", "sources": ["q"] },
    { "ref": "les-1", "kind": "lesson", "epistemic": "inference", "title": "التخطيط المبكر",
      "content": "قد يسهم التخطيط المبكر في تقليل التوتر قبل التسليم." },
    { "ref": "goal-1", "kind": "goal", "title": "العمل في التقنية الزراعية", "content": "هدفي العمل في شركة تقنية زراعية.",
      "valid_from": "2026-06-01", "reason": "مشروع الري غيّر اتجاهي",
      "history": [{ "content": "هدفي العمل في شركة استشارات.", "valid_from": "2025-09-01" }] },
    { "ref": "job-1", "kind": "project", "title": "تدريب صيفي", "content": "تدريب صيفي (يونيو أو يوليو 2025).",
      "status": "needs_review", "note": "مصدران يختلفان في التاريخ" }
  ],
  "links": [{ "from": "int-1", "to": "goal-1", "relation": "advances_goal", "reason": "الاهتمام يخدم الهدف", "inferred": true }],
  "tensions": [{ "a": "les-1", "b": "goal-1", "explanation": "قد تتطلب الوظيفة مواعيد ضيقة.", "kind": "goal_tension" }]
}
```

Field reference: `kind` ∈ person, project, skill, goal, decision, idea, document, fact, belief, plan, memory, interest, preference, lesson · `epistemic` ∈ fact (default), belief, plan, decision, assumption, question, inference · `relation` ∈ relates_to, supports, contradicts, depends_on, part_of, involves, requires_skill, advances_goal, decided_by, derived_from, inspired_by, supersedes · `status` ∈ approved (default), needs_review · dates `YYYY-MM-DD` or ISO-8601 · `ref` letters, digits, `.`, `_`, `-` (≤ 64).

## Deployment note
The kinds interest / preference / lesson and the status `inference` need migration `20261203090621_knowledge_kinds.sql` on the database first; until then a pack using them fails at write time with a clear error and writes nothing for those items.

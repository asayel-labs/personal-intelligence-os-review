-- Per-item AI access (privacy by design).
-- 'allowed': the memory may be sent to the AI provider (prompts, embeddings).
-- 'private': kept in the system only (brain, evolution, keyword search, export) and never sent to a
-- model. Versions, evidence and the source excerpts it cites inherit the setting through the memory;
-- the application enforces it on every AI path and checks the outgoing text (lib/ai/privacy.ts).
-- It is a setting, not content: changing it creates no version and leaves history untouched.
alter table public.memories
  add column ai_access text not null default 'allowed'
  constraint memories_ai_access_check check (ai_access in ('allowed', 'private'));

comment on column public.memories.ai_access is
  'Allowed | private. Private memories (all versions, and the excerpts their evidence cites) are never sent to an AI provider.';

-- The owner changes it through the existing RLS update policy; no other column becomes writable.
grant update (ai_access) on public.memories to authenticated;

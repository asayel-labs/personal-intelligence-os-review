-- Personal knowledge kinds and the "approved inference" status (-- prepared for review, apply before deploying code that writes these values).
--   memory_kind      + interest (اهتمام), preference (تفضيل), lesson (درس)
--   epistemic_status + inference: a conclusion drawn from facts (by the owner, or by AI and then
--                      approved by the owner), kept distinct from a fact the owner stated.
-- Enum values are only added, never removed or renamed: existing rows and policies are unaffected.
alter type public.memory_kind add value if not exists 'interest';
alter type public.memory_kind add value if not exists 'preference';
alter type public.memory_kind add value if not exists 'lesson';
alter type public.epistemic_status add value if not exists 'inference';

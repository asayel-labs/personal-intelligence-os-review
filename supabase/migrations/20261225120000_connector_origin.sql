-- «روافد المعرفة». Enum values live in their own migration: Postgres cannot use a new
-- value in the transaction that adds it, and cannot drop one (rollback note: .down.md).
alter type public.knowledge_origin add value if not exists 'connector';
alter type public.source_kind add value if not exists 'connected';

-- «ما لم أعرفه بعد». A separate migration because an enum value cannot be used in the
-- transaction that adds it, and cannot be dropped: unused, it is inert (rollback note: .down.md).
alter type public.knowledge_origin add value if not exists 'blind_spot';

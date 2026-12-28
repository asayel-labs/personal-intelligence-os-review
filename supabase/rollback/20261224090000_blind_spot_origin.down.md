# Rollback for 20261224090000_blind_spot_origin

PostgreSQL cannot drop a value from an enum. `blind_spot` (`knowledge_origin`) is only *added*; nothing
existing changes. Rollback = deploy the previous code; the unused value is inert. Rows that carry it are
approved knowledge and stay:

```sql
select count(*) from public.memory_versions where origin = 'blind_spot';
select count(*) from public.review_batches where origin = 'blind_spot';
```

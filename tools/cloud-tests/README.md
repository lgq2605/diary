# Cloud tests (developer tools — the website never loads these files)

They need Node 18+, Python 3 with `pip install psycopg2-binary playwright` (+ `playwright install chromium`) and a **scratch** PostgreSQL 14+ (never your real Supabase project).

```bash
# 1. a scratch database with the pieces Supabase normally provides, then the migration (run it twice: it must be idempotent)
createdb diarytest
psql diarytest -f pgstub.sql          # roles anon/authenticated + a minimal storage schema (see below)
psql diarytest -v ON_ERROR_STOP=1 -f ../../supabase-schema.sql

# 2. SQL behaviour tests (run as the anon role, like the website)
PGURL=postgresql://user:pw@127.0.0.1/diarytest python3 schema_test.py

# 3. merge / mapping logic of cloud-store.js (no database, no browser)
node merge_test.js

# 3b. website importer (ZIP / folder / .html detection):  node import_test.js
# 4c. private websites end-to-end (upload, service worker + blob rendering, viewer, deletion): STAGE=1|2|3 python3 e2e_site_test.py

# 4b. deletion end-to-end (pages, photos, moods, offline queue): STAGE=1 then STAGE=2 python3 e2e_delete_test.py

# 4. browser end-to-end: serves a copy of the site + a mock Supabase that calls the REAL SQL functions
#    (copy the site to /tmp/site first, put http://127.0.0.1:8123 + any 20+ character key in its supabase-config.js, and add stub Websites/ files if that folder is missing)
PGURL=... python3 mock_supabase.py /tmp/site 8123 &
PGURL=... python3 e2e_test.py          # STAGE=1|2|3 runs one third at a time
```

`pgstub.sql`:
```sql
do $$ begin
  if not exists (select 1 from pg_roles where rolname='anon') then create role anon nologin; end if;
  if not exists (select 1 from pg_roles where rolname='authenticated') then create role authenticated nologin; end if;
end $$;
create schema if not exists storage;
create table if not exists storage.buckets (id text primary key, name text, public boolean, file_size_limit bigint, allowed_mime_types text[]);
create table if not exists storage.objects (id uuid primary key default gen_random_uuid(), bucket_id text, name text, metadata jsonb);
alter table storage.objects enable row level security;
grant usage on schema public, storage to anon, authenticated;
grant insert, delete, select on storage.objects to anon, authenticated;
```

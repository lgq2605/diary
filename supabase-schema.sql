-- =====================================================================================================================
--  Diary of — cloud schema for Supabase (Postgres + Storage)
--
--  HOW TO RUN: Supabase dashboard -> SQL Editor -> New query -> paste this whole file -> Run.
--  It is safe to run again later (every statement is idempotent), e.g. after updating the app.
--  Step-by-step instructions with screenshots-in-words: docs/CLOUD_SYNC.md
--
--  SECURITY MODEL (read this once)
--   * The website only ever uses the public "anon" key. Row-Level Security is ON for every table and there are NO
--     policies for anon/authenticated, so nobody can SELECT, INSERT, UPDATE or DELETE a table directly. The tables cannot
--     be listed, so passcode_hash / owner_token_hash can never be read through the API.
--   * Everything goes through SECURITY DEFINER functions (RPC) below. They check the Diary Code + passcode hash, or the
--     Owner Token hash, on the server before touching a row.
--   * The browser never sends a plain passcode or a plain Owner Key: it sends SHA-256 hashes salted with the Diary Code.
--     The server hashes them once more before storing/comparing, so a copy of the table is not enough to log in.
--   * A 4-digit passcode only has 10,000 possibilities, so unlock_diary() also throttles wrong guesses per diary
--     (12 wrong tries -> locked for 5 minutes). The Owner Key (160 bits) is what protects editing.
-- =====================================================================================================================

-- ---------------------------------------------------------------------------------------------------------------------
-- 1. TABLES
-- ---------------------------------------------------------------------------------------------------------------------
create table if not exists public.diaries (
  id               uuid primary key default gen_random_uuid(),
  diary_code       text not null,                                  -- normalised: trimmed + UPPERCASE (3-32 chars: A-Z 0-9 - _)
  passcode_hash    text not null,                                  -- sha256 of the client's salted hash of the 4-digit combination
  owner_token_hash text not null,                                  -- sha256 of the client's salted hash of the Owner Key
  settings         jsonb not null default '{"pageNumbers": true}'::jsonb,
  created_at       timestamptz not null default now(),
  updated_at       timestamptz not null default now(),
  constraint diaries_code_format check (diary_code ~ '^[A-Z0-9][A-Z0-9_-]{2,31}$')
);
create unique index if not exists diaries_diary_code_key on public.diaries (diary_code);

create table if not exists public.diary_pages (
  id               text primary key,                               -- stable page id made by the app (the inside cover is stored as 'cover:<diary id>')
  diary_id         uuid not null references public.diaries(id) on delete cascade,
  page_order       int  not null default 0,                        -- 0 = inside of the front cover, 1..n = numbered pages
  title            text not null default '',
  content          jsonb,                                          -- Tiptap document (null = a blank page)
  mode             text not null default 'traditional' check (mode in ('traditional', 'scrapbook')),
  scrapbook_layout jsonb,
  entry_date       date,
  entry_mood       text,
  is_favorited     boolean not null default false,
  is_bookmarked    boolean not null default false,
  updated_at       timestamptz not null default now()
);
create index if not exists diary_pages_diary_order_idx on public.diary_pages (diary_id, page_order);

create table if not exists public.diary_photos (
  asset_id     text primary key,                                   -- the app's stable photo id (referenced from page content)
  diary_id     uuid not null references public.diaries(id) on delete cascade,
  page_id      text,
  storage_path text not null,                                      -- '<diary id>/<asset id>.<ext>' inside the diary-media bucket
  caption      text not null default '',
  is_memory    boolean not null default false,                     -- manual Memory Gallery opt-in
  meta         jsonb not null default '{}'::jsonb,                 -- dimensions, alignment, width, original name, mime type
  created_at   timestamptz not null default now()
);
create index if not exists diary_photos_diary_idx on public.diary_photos (diary_id);
create unique index if not exists diary_photos_path_key on public.diary_photos (storage_path);

create table if not exists public.diary_daily_moods (
  diary_id  uuid not null references public.diaries(id) on delete cascade,
  mood_date date not null,
  mood      text not null,
  primary key (diary_id, mood_date)
);

-- the mini websites a diary's owner uploaded ("website portals"). Private to the diary: the rows are only returned by unlock_diary() after a valid code + passcode,
-- and the files live under <diary id>/websites/<site id>/ in the diary-sites bucket.
create table if not exists public.diary_websites (
  site_id              text primary key,                                -- the app's stable site id (a portal block on a page refers to it)
  diary_id             uuid not null references public.diaries(id) on delete cascade,
  page_id              text,                                            -- the page it was uploaded on
  title                text not null default '',
  entry_path           text not null,                                   -- the site's start page, relative to the site folder (e.g. index.html)
  preview_storage_path text,                                            -- the picture shown on the diary page (one of the site's files)
  manifest             jsonb not null default '[]'::jsonb,              -- [{ path, type, size, storage_path }] for every file of the site
  config               jsonb not null default '{}'::jsonb,              -- aspect ratio, background colour, ...
  created_at           timestamptz not null default now()
);
create index if not exists diary_websites_diary_idx on public.diary_websites (diary_id);

-- wrong-passcode counter (never exposed; RLS on, no policies)
create table if not exists public.diary_unlock_throttle (
  diary_id     uuid primary key references public.diaries(id) on delete cascade,
  fail_count   int not null default 0,
  window_start timestamptz not null default now(),
  locked_until timestamptz
);

-- ---------------------------------------------------------------------------------------------------------------------
-- 2. ROW-LEVEL SECURITY: on, with no policies = closed to anon / authenticated. Only the functions below can touch rows.
-- ---------------------------------------------------------------------------------------------------------------------
alter table public.diaries               enable row level security;
alter table public.diary_pages           enable row level security;
alter table public.diary_photos          enable row level security;
alter table public.diary_daily_moods     enable row level security;
alter table public.diary_unlock_throttle enable row level security;
alter table public.diary_websites        enable row level security;

revoke all on public.diaries, public.diary_pages, public.diary_photos, public.diary_daily_moods, public.diary_unlock_throttle, public.diary_websites from anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------------
-- 3. HELPERS (not callable from the browser)
-- ---------------------------------------------------------------------------------------------------------------------
create or replace function public._diary_norm_code(p text) returns text
language sql immutable as $$ select upper(btrim(coalesce(p, ''))) $$;

create or replace function public._diary_hash(p text) returns text            -- the server-side second hash
language sql immutable as $$ select encode(sha256(convert_to(coalesce(p, ''), 'UTF8')), 'hex') $$;

create or replace function public._diary_is_hex64(p text) returns boolean
language sql immutable as $$ select p is not null and p ~ '^[0-9a-f]{64}$' $$;

create or replace function public._diary_ms(p timestamptz) returns bigint
language sql immutable as $$ select (extract(epoch from p) * 1000)::bigint $$;

-- raises 'not_owner' unless (diary, owner token hash) match
create or replace function public._diary_assert_owner(p_diary_id uuid, p_owner_token_hash text) returns void
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  if p_diary_id is null or not public._diary_is_hex64(p_owner_token_hash)
     or not exists (select 1 from public.diaries d where d.id = p_diary_id and d.owner_token_hash = public._diary_hash(p_owner_token_hash)) then
    raise exception 'not_owner' using errcode = '42501';
  end if;
end $$;

-- cover pages of different diaries all share the app-side id 'cover-inside': store them under a per-diary id
create or replace function public._diary_page_key(p_diary_id uuid, p_id text) returns text
language sql immutable as $$ select case when p_id = 'cover-inside' then 'cover:' || p_diary_id::text else p_id end $$;

create or replace function public._diary_page_json(r public.diary_pages) returns jsonb
language sql immutable as $$
  select jsonb_build_object(
    'id', case when r.id like 'cover:%' then 'cover-inside' else r.id end,
    'page_order', r.page_order, 'title', r.title, 'content', r.content, 'mode', r.mode, 'scrapbook_layout', r.scrapbook_layout,
    'entry_date', r.entry_date, 'entry_mood', r.entry_mood, 'is_favorited', r.is_favorited, 'is_bookmarked', r.is_bookmarked,
    'updated_at', public._diary_ms(r.updated_at))
$$;

-- one page upsert; returns true if it was written, false if the stored copy is newer (the writer is out of date)
create or replace function public._diary_upsert_page(p_diary_id uuid, p jsonb) returns boolean
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_id text := public._diary_page_key(p_diary_id, p->>'id');
  v_at timestamptz := to_timestamp(coalesce((p->>'updated_at')::numeric, 0) / 1000.0);
  v_mode text := coalesce(nullif(p->>'mode', ''), 'traditional');
  v_content jsonb := case when jsonb_typeof(p->'content') = 'object' then p->'content' else null end;
  v_other uuid; v_rows int;
begin
  if v_id is null or v_id = '' or length(v_id) > 80 then raise exception 'invalid_page' using errcode = '22023'; end if;
  if v_mode not in ('traditional', 'scrapbook') then raise exception 'invalid_mode' using errcode = '22023'; end if;
  if v_content is not null and pg_column_size(v_content) > 1500000 then raise exception 'page_too_large' using errcode = '22023'; end if;
  if (p->>'entry_mood') is not null and (p->>'entry_mood') !~ '^[a-z]{1,20}$' then raise exception 'invalid_mood' using errcode = '22023'; end if;
  select diary_id into v_other from public.diary_pages where id = v_id;
  if v_other is not null and v_other <> p_diary_id then raise exception 'id_conflict' using errcode = '23505'; end if;   -- never touch another diary's page
  insert into public.diary_pages as t (id, diary_id, page_order, title, content, mode, scrapbook_layout, entry_date, entry_mood, is_favorited, is_bookmarked, updated_at)
  values (v_id, p_diary_id, greatest(0, coalesce((p->>'page_order')::int, 0)), left(coalesce(p->>'title', ''), 200), v_content, v_mode,
          case when jsonb_typeof(p->'scrapbook_layout') in ('object', 'array') then p->'scrapbook_layout' else null end,
          nullif(p->>'entry_date', '')::date, nullif(p->>'entry_mood', ''), coalesce((p->>'is_favorited')::boolean, false), coalesce((p->>'is_bookmarked')::boolean, false), v_at)
  on conflict (id) do update set
    page_order = excluded.page_order, title = excluded.title, content = excluded.content, mode = excluded.mode, scrapbook_layout = excluded.scrapbook_layout,
    entry_date = excluded.entry_date, entry_mood = excluded.entry_mood, is_favorited = excluded.is_favorited, is_bookmarked = excluded.is_bookmarked, updated_at = excluded.updated_at
  where t.diary_id = excluded.diary_id and t.updated_at <= excluded.updated_at;
  get diagnostics v_rows = row_count;
  if v_rows > 0 then update public.diaries set updated_at = now() where id = p_diary_id; end if;
  return v_rows > 0;
end $$;

-- ---------------------------------------------------------------------------------------------------------------------
-- 4. PUBLIC RPC: create / check / unlock
-- ---------------------------------------------------------------------------------------------------------------------
-- create_diary: -> { created, diary_id, diary_code }  or  { created:false, error:'taken' | 'invalid_code' | 'invalid_hash' }
create or replace function public.create_diary(p_code text, p_passcode_hash text, p_owner_token_hash text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_code text := public._diary_norm_code(p_code); v_id uuid;
begin
  if v_code !~ '^[A-Z0-9][A-Z0-9_-]{2,31}$' then return jsonb_build_object('created', false, 'error', 'invalid_code'); end if;
  if not public._diary_is_hex64(p_passcode_hash) or not public._diary_is_hex64(p_owner_token_hash) then return jsonb_build_object('created', false, 'error', 'invalid_hash'); end if;
  if exists (select 1 from public.diaries where diary_code = v_code) then return jsonb_build_object('created', false, 'error', 'taken'); end if;
  begin
    insert into public.diaries (diary_code, passcode_hash, owner_token_hash)
    values (v_code, public._diary_hash(p_passcode_hash), public._diary_hash(p_owner_token_hash)) returning id into v_id;
  exception when unique_violation then
    return jsonb_build_object('created', false, 'error', 'taken');
  end;
  return jsonb_build_object('created', true, 'diary_id', v_id, 'diary_code', v_code);
end $$;

-- check_diary_exists: -> { exists: boolean }
create or replace function public.check_diary_exists(p_code text) returns jsonb
language sql stable security definer set search_path = public, pg_temp as $$
  select jsonb_build_object('exists', exists (select 1 from public.diaries where diary_code = public._diary_norm_code(p_code)))
$$;

-- unlock_diary: wrong code / wrong passcode -> { unlocked:false } (plus locked + retry_after while throttled)
--               right passcode -> { unlocked:true, role:'owner'|'viewer', diary_id, diary_code, settings, pages, photos, daily_moods, websites }
create or replace function public.unlock_diary(p_code text, p_passcode_hash text, p_owner_token_hash text default null) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  d public.diaries; th public.diary_unlock_throttle; v_role text; v_wait int;
  c_max constant int := 12; c_window constant interval := interval '10 minutes'; c_lock constant interval := interval '5 minutes';
begin
  select * into d from public.diaries where diary_code = public._diary_norm_code(p_code);
  if not found or not public._diary_is_hex64(p_passcode_hash) then return jsonb_build_object('unlocked', false); end if;

  select * into th from public.diary_unlock_throttle where diary_id = d.id;
  if found and th.locked_until is not null and th.locked_until > now() then
    v_wait := ceil(extract(epoch from (th.locked_until - now())))::int;
    return jsonb_build_object('unlocked', false, 'locked', true, 'retry_after', v_wait);
  end if;

  if d.passcode_hash <> public._diary_hash(p_passcode_hash) then
    insert into public.diary_unlock_throttle as t (diary_id, fail_count, window_start, locked_until) values (d.id, 1, now(), null)
    on conflict (diary_id) do update set
      fail_count   = case when t.locked_until is not null or now() - t.window_start > c_window then 1 else t.fail_count + 1 end,
      window_start = case when t.locked_until is not null or now() - t.window_start > c_window then now() else t.window_start end,
      locked_until = case when (case when t.locked_until is not null or now() - t.window_start > c_window then 1 else t.fail_count + 1 end) >= c_max then now() + c_lock else null end;
    select * into th from public.diary_unlock_throttle where diary_id = d.id;
    if th.locked_until is not null and th.locked_until > now() then
      return jsonb_build_object('unlocked', false, 'locked', true, 'retry_after', ceil(extract(epoch from (th.locked_until - now())))::int);
    end if;
    return jsonb_build_object('unlocked', false);
  end if;

  delete from public.diary_unlock_throttle where diary_id = d.id;
  v_role := case when public._diary_is_hex64(p_owner_token_hash) and d.owner_token_hash = public._diary_hash(p_owner_token_hash) then 'owner' else 'viewer' end;
  return jsonb_build_object(
    'unlocked', true, 'role', v_role, 'diary_id', d.id, 'diary_code', d.diary_code, 'settings', d.settings,
    'pages',  coalesce((select jsonb_agg(public._diary_page_json(p) order by p.page_order) from public.diary_pages p where p.diary_id = d.id), '[]'::jsonb),
    'photos', coalesce((select jsonb_agg(jsonb_build_object('asset_id', f.asset_id, 'page_id', f.page_id, 'storage_path', f.storage_path, 'caption', f.caption,
                          'is_memory', f.is_memory, 'meta', f.meta, 'created_at', public._diary_ms(f.created_at)) order by f.created_at) from public.diary_photos f where f.diary_id = d.id), '[]'::jsonb),
    'daily_moods', coalesce((select jsonb_agg(jsonb_build_object('mood_date', m.mood_date, 'mood', m.mood) order by m.mood_date) from public.diary_daily_moods m where m.diary_id = d.id), '[]'::jsonb),
    'websites', coalesce((select jsonb_agg(jsonb_build_object('site_id', w.site_id, 'page_id', w.page_id, 'title', w.title, 'entry_path', w.entry_path, 'preview_storage_path', w.preview_storage_path,
                          'manifest', w.manifest, 'config', w.config, 'created_at', public._diary_ms(w.created_at)) order by w.created_at) from public.diary_websites w where w.diary_id = d.id), '[]'::jsonb));
end $$;

-- ---------------------------------------------------------------------------------------------------------------------
-- 5. OWNER-ONLY WRITE RPCs: each one verifies (diary id, owner token hash) on the server first
-- ---------------------------------------------------------------------------------------------------------------------
-- upsert_diary_page -> { applied }   (applied:false = the stored page is newer than the one sent)
create or replace function public.upsert_diary_page(p_diary_id uuid, p_owner_token_hash text, p_page jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public._diary_assert_owner(p_diary_id, p_owner_token_hash);
  return jsonb_build_object('applied', public._diary_upsert_page(p_diary_id, p_page));
end $$;

-- upsert_diary_pages: the same for a JSON array (first save of a new diary, restoring a backup) -> { applied, skipped }
create or replace function public.upsert_diary_pages(p_diary_id uuid, p_owner_token_hash text, p_pages jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare e jsonb; a int := 0; s int := 0;
begin
  perform public._diary_assert_owner(p_diary_id, p_owner_token_hash);
  if jsonb_typeof(p_pages) <> 'array' or jsonb_array_length(p_pages) > 2000 then raise exception 'invalid_pages' using errcode = '22023'; end if;
  for e in select * from jsonb_array_elements(p_pages) loop
    if public._diary_upsert_page(p_diary_id, e) then a := a + 1; else s := s + 1; end if;
  end loop;
  return jsonb_build_object('applied', a, 'skipped', s);
end $$;

-- reorder_diary_pages: p_order = the page ids in reading order (the inside cover is always order 0)
create or replace function public.reorder_diary_pages(p_diary_id uuid, p_owner_token_hash text, p_order text[]) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public._diary_assert_owner(p_diary_id, p_owner_token_hash);
  if array_length(p_order, 1) > 5000 then raise exception 'invalid_order' using errcode = '22023'; end if;
  update public.diary_pages p set page_order = x.n
    from (select public._diary_page_key(p_diary_id, id) as key, n::int as n from unnest(p_order) with ordinality as u(id, n)) x
   where p.diary_id = p_diary_id and p.id = x.key and p.id not like 'cover:%';
  update public.diaries set updated_at = now() where id = p_diary_id;
  return jsonb_build_object('ok', true);
end $$;

create or replace function public.delete_diary_page(p_diary_id uuid, p_owner_token_hash text, p_page_id text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_key text := public._diary_page_key(p_diary_id, p_page_id); v_ord int;
begin
  perform public._diary_assert_owner(p_diary_id, p_owner_token_hash);
  delete from public.diary_pages where id = v_key and diary_id = p_diary_id returning page_order into v_ord;
  if v_ord is not null and v_ord > 0 then update public.diary_pages set page_order = page_order - 1 where diary_id = p_diary_id and page_order > v_ord; end if;
  update public.diaries set updated_at = now() where id = p_diary_id;
  return jsonb_build_object('deleted', v_ord is not null);
end $$;

-- upsert_diary_photo: the file itself is uploaded to Storage first (same path as storage_path), then this row registers it
create or replace function public.upsert_diary_photo(p_diary_id uuid, p_owner_token_hash text, p_photo jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_id text := p_photo->>'asset_id'; v_path text := p_photo->>'storage_path'; v_other uuid;
begin
  perform public._diary_assert_owner(p_diary_id, p_owner_token_hash);
  if v_id is null or v_id = '' or length(v_id) > 80 or v_path is null or v_path not like p_diary_id::text || '/%' or length(v_path) > 200 or v_path like '%..%' then
    raise exception 'invalid_photo' using errcode = '22023';
  end if;
  select diary_id into v_other from public.diary_photos where asset_id = v_id;
  if v_other is not null and v_other <> p_diary_id then raise exception 'id_conflict' using errcode = '23505'; end if;
  insert into public.diary_photos as t (asset_id, diary_id, page_id, storage_path, caption, is_memory, meta, created_at)
  values (v_id, p_diary_id, nullif(p_photo->>'page_id', ''), v_path, left(coalesce(p_photo->>'caption', ''), 2000), coalesce((p_photo->>'is_memory')::boolean, false),
          case when jsonb_typeof(p_photo->'meta') = 'object' then p_photo->'meta' else '{}'::jsonb end,
          to_timestamp(coalesce((p_photo->>'created_at')::numeric, extract(epoch from now()) * 1000) / 1000.0))
  on conflict (asset_id) do update set page_id = excluded.page_id, caption = excluded.caption, is_memory = excluded.is_memory, meta = excluded.meta
  where t.diary_id = excluded.diary_id;
  return jsonb_build_object('ok', true);
end $$;

-- delete_diary_photo -> { deleted, storage_path }: the app then removes the file from the bucket (allowed once no row points at it)
create or replace function public.delete_diary_photo(p_diary_id uuid, p_owner_token_hash text, p_asset_id text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_path text;
begin
  perform public._diary_assert_owner(p_diary_id, p_owner_token_hash);
  delete from public.diary_photos where asset_id = p_asset_id and diary_id = p_diary_id returning storage_path into v_path;
  return jsonb_build_object('deleted', v_path is not null, 'storage_path', v_path);
end $$;

-- upsert_daily_mood: an empty / null mood clears the day
create or replace function public.upsert_daily_mood(p_diary_id uuid, p_owner_token_hash text, p_date date, p_mood text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
begin
  perform public._diary_assert_owner(p_diary_id, p_owner_token_hash);
  if p_date is null then raise exception 'invalid_date' using errcode = '22023'; end if;
  if p_mood is null or p_mood = '' then
    delete from public.diary_daily_moods where diary_id = p_diary_id and mood_date = p_date;
  else
    if p_mood !~ '^[a-z]{1,20}$' then raise exception 'invalid_mood' using errcode = '22023'; end if;
    insert into public.diary_daily_moods (diary_id, mood_date, mood) values (p_diary_id, p_date, p_mood)
    on conflict (diary_id, mood_date) do update set mood = excluded.mood;
  end if;
  return jsonb_build_object('ok', true);
end $$;

-- delete_daily_mood: removes the day's row (upsert_daily_mood with an empty mood does the same; the app uses this one)
create or replace function public.delete_daily_mood(p_diary_id uuid, p_owner_token_hash text, p_date date) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_rows int;
begin
  perform public._diary_assert_owner(p_diary_id, p_owner_token_hash);
  if p_date is null then raise exception 'invalid_date' using errcode = '22023'; end if;
  delete from public.diary_daily_moods where diary_id = p_diary_id and mood_date = p_date;
  get diagnostics v_rows = row_count;
  return jsonb_build_object('deleted', v_rows > 0);
end $$;

-- upsert_diary_website: registers an uploaded site. Its files are uploaded to the diary-sites bucket first, under <diary id>/websites/<site id>/ (the storage_path of every file).
create or replace function public.upsert_diary_website(p_diary_id uuid, p_owner_token_hash text, p_site jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare
  v_id text := p_site->>'site_id'; v_prefix text; v_other uuid; v_entry text := p_site->>'entry_path'; v_prev text := nullif(p_site->>'preview_storage_path', ''); e jsonb; n int := 0;
begin
  perform public._diary_assert_owner(p_diary_id, p_owner_token_hash);
  if v_id is null or v_id !~ '^[A-Za-z0-9_-]{6,60}$' then raise exception 'invalid_site' using errcode = '22023'; end if;
  if v_entry is null or v_entry = '' or length(v_entry) > 300 or v_entry like '%..%' then raise exception 'invalid_site' using errcode = '22023'; end if;
  if jsonb_typeof(p_site->'manifest') <> 'array' or jsonb_array_length(p_site->'manifest') > 1500 or length((p_site->'manifest')::text) > 600000 then raise exception 'invalid_manifest' using errcode = '22023'; end if;
  v_prefix := p_diary_id::text || '/websites/' || v_id || '/';
  for e in select * from jsonb_array_elements(p_site->'manifest') loop
    if jsonb_typeof(e) <> 'object' or coalesce(e->>'storage_path', '') not like v_prefix || '%' or (e->>'storage_path') like '%..%' or length(coalesce(e->>'path', '')) not between 1 and 300 then
      raise exception 'invalid_manifest' using errcode = '22023';
    end if;
    n := n + 1;
  end loop;
  if n = 0 then raise exception 'invalid_manifest' using errcode = '22023'; end if;
  if v_prev is not null and (v_prev not like v_prefix || '%' or v_prev like '%..%') then raise exception 'invalid_site' using errcode = '22023'; end if;
  select diary_id into v_other from public.diary_websites where site_id = v_id;
  if v_other is not null and v_other <> p_diary_id then raise exception 'id_conflict' using errcode = '23505'; end if;
  insert into public.diary_websites as t (site_id, diary_id, page_id, title, entry_path, preview_storage_path, manifest, config, created_at)
  values (v_id, p_diary_id, nullif(p_site->>'page_id', ''), left(coalesce(p_site->>'title', ''), 200), v_entry, v_prev, p_site->'manifest',
          case when jsonb_typeof(p_site->'config') = 'object' and length((p_site->'config')::text) < 4000 then p_site->'config' else '{}'::jsonb end,
          to_timestamp(coalesce((p_site->>'created_at')::numeric, extract(epoch from now()) * 1000) / 1000.0))
  on conflict (site_id) do update set page_id = excluded.page_id, title = excluded.title, entry_path = excluded.entry_path, preview_storage_path = excluded.preview_storage_path,
    manifest = excluded.manifest, config = excluded.config
  where t.diary_id = excluded.diary_id;
  update public.diaries set updated_at = now() where id = p_diary_id;
  return jsonb_build_object('ok', true, 'files', n);
end $$;

-- delete_diary_website -> { deleted, storage_paths }: the row goes first; the app then removes the listed files from the bucket (allowed once no row points at the site)
create or replace function public.delete_diary_website(p_diary_id uuid, p_owner_token_hash text, p_site_id text) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v_manifest jsonb; v_prev text; v_paths jsonb;
begin
  perform public._diary_assert_owner(p_diary_id, p_owner_token_hash);
  delete from public.diary_websites where site_id = p_site_id and diary_id = p_diary_id returning manifest, preview_storage_path into v_manifest, v_prev;
  if v_manifest is null then return jsonb_build_object('deleted', false, 'storage_paths', '[]'::jsonb); end if;
  select coalesce(jsonb_agg(distinct x), '[]'::jsonb) into v_paths from (select e->>'storage_path' as x from jsonb_array_elements(v_manifest) e union select v_prev) q where x is not null;
  update public.diaries set updated_at = now() where id = p_diary_id;
  return jsonb_build_object('deleted', true, 'storage_paths', v_paths);
end $$;

-- update_diary_settings: merges the keys sent into the stored settings (small JSON object only)
create or replace function public.update_diary_settings(p_diary_id uuid, p_owner_token_hash text, p_settings jsonb) returns jsonb
language plpgsql security definer set search_path = public, pg_temp as $$
declare v jsonb;
begin
  perform public._diary_assert_owner(p_diary_id, p_owner_token_hash);
  if jsonb_typeof(p_settings) <> 'object' or length(p_settings::text) > 4000 then raise exception 'invalid_settings' using errcode = '22023'; end if;
  update public.diaries set settings = settings || p_settings, updated_at = now() where id = p_diary_id returning settings into v;
  return jsonb_build_object('settings', v);
end $$;

-- who may call what: the browser (anon) may call the public functions only; the helpers stay private
revoke all on function public._diary_norm_code(text), public._diary_hash(text), public._diary_is_hex64(text), public._diary_ms(timestamptz),
  public._diary_assert_owner(uuid, text), public._diary_page_key(uuid, text), public._diary_page_json(public.diary_pages), public._diary_upsert_page(uuid, jsonb) from public, anon, authenticated;
revoke all on function public.create_diary(text, text, text), public.check_diary_exists(text), public.unlock_diary(text, text, text),
  public.upsert_diary_page(uuid, text, jsonb), public.upsert_diary_pages(uuid, text, jsonb), public.reorder_diary_pages(uuid, text, text[]),
  public.delete_diary_page(uuid, text, text), public.upsert_diary_photo(uuid, text, jsonb), public.delete_diary_photo(uuid, text, text),
  public.upsert_daily_mood(uuid, text, date, text), public.delete_daily_mood(uuid, text, date), public.upsert_diary_website(uuid, text, jsonb), public.delete_diary_website(uuid, text, text), public.update_diary_settings(uuid, text, jsonb) from public;
grant execute on function public.create_diary(text, text, text), public.check_diary_exists(text), public.unlock_diary(text, text, text),
  public.upsert_diary_page(uuid, text, jsonb), public.upsert_diary_pages(uuid, text, jsonb), public.reorder_diary_pages(uuid, text, text[]),
  public.delete_diary_page(uuid, text, text), public.upsert_diary_photo(uuid, text, jsonb), public.delete_diary_photo(uuid, text, text),
  public.upsert_daily_mood(uuid, text, date, text), public.delete_daily_mood(uuid, text, date), public.upsert_diary_website(uuid, text, jsonb), public.delete_diary_website(uuid, text, text), public.update_diary_settings(uuid, text, jsonb) to anon, authenticated;

-- ---------------------------------------------------------------------------------------------------------------------
-- 6. STORAGE: the public "diary-media" bucket for photos
--    Files are read through their public URL, whose path ('<diary id>/<random photo id>.<ext>') cannot be guessed or listed.
--    Storage cannot see the Owner Key, so its policies are deliberately narrow:
--      * INSERT only into the folder of an existing diary (never overwrite: there is no UPDATE policy);
--      * SELECT and DELETE only for a file that no diary_photos row points at. The owner first un-registers a photo through the
--        delete_diary_photo() RPC, and only then removes its file. Storage looks an object up (SELECT) before it deletes it, so
--        DELETE alone silently removes NOTHING: remove() answers "ok" with an empty list and the file stays in the bucket.
--        (That was the cause of pictures staying in the bucket after they were deleted in the diary.)
--    Because the SELECT policy covers unregistered files only, a registered photo can never be listed, replaced or deleted through
--    the API, and the bucket can not be listed for photos in use. A viewer who knows a diary id could add stray files, nothing more.
-- ---------------------------------------------------------------------------------------------------------------------
create or replace function public._diary_media_path_ok(p_name text) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select p_name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/[A-Za-z0-9_.-]{1,100}$'
     and exists (select 1 from public.diaries d where d.id = split_part(p_name, '/', 1)::uuid)
$$;
create or replace function public._diary_media_orphan(p_name text) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select not exists (select 1 from public.diary_photos f where f.storage_path = p_name)
$$;
revoke all on function public._diary_media_path_ok(text), public._diary_media_orphan(text) from public;
grant execute on function public._diary_media_path_ok(text), public._diary_media_orphan(text) to anon, authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('diary-media', 'diary-media', true, 26214400, array['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/avif', 'image/bmp'])
on conflict (id) do update set public = true, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "diary-media: add to an existing diary" on storage.objects;
create policy "diary-media: add to an existing diary" on storage.objects for insert to anon, authenticated
  with check (bucket_id = 'diary-media' and public._diary_media_path_ok(name));

drop policy if exists "diary-media: find unregistered files" on storage.objects;
create policy "diary-media: find unregistered files" on storage.objects for select to anon, authenticated
  using (bucket_id = 'diary-media' and public._diary_media_orphan(name));

drop policy if exists "diary-media: remove unregistered files" on storage.objects;
create policy "diary-media: remove unregistered files" on storage.objects for delete to anon, authenticated
  using (bucket_id = 'diary-media' and public._diary_media_orphan(name));

-- ---------------------------------------------------------------------------------------------------------------------
-- 7. STORAGE: the public "diary-sites" bucket for uploaded websites (<diary id>/websites/<site id>/<file>)
--    Same idea as diary-media: unguessable paths, read through the public URL (the app downloads the files and serves them itself, with the right content types),
--    files can only be ADDED inside an existing diary's websites folder, and only be found / deleted once no diary_websites row points at the site
--    (the owner deletes the row with delete_diary_website() first).
-- ---------------------------------------------------------------------------------------------------------------------
create or replace function public._diary_site_path_ok(p_name text) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select p_name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/websites/[A-Za-z0-9_-]{6,60}/[A-Za-z0-9_.-]{1,150}$'
     and exists (select 1 from public.diaries d where d.id = split_part(p_name, '/', 1)::uuid)
$$;
create or replace function public._diary_site_orphan(p_name text) returns boolean
language sql stable security definer set search_path = public, pg_temp as $$
  select p_name ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/websites/[A-Za-z0-9_-]{6,60}/'
     and not exists (select 1 from public.diary_websites w where w.diary_id = split_part(p_name, '/', 1)::uuid and w.site_id = split_part(p_name, '/', 3))
$$;
revoke all on function public._diary_site_path_ok(text), public._diary_site_orphan(text) from public;
grant execute on function public._diary_site_path_ok(text), public._diary_site_orphan(text) to anon, authenticated;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('diary-sites', 'diary-sites', true, 47185920, null)
on conflict (id) do update set public = true, file_size_limit = excluded.file_size_limit, allowed_mime_types = null;

drop policy if exists "diary-sites: add to an existing diary" on storage.objects;
create policy "diary-sites: add to an existing diary" on storage.objects for insert to anon, authenticated
  with check (bucket_id = 'diary-sites' and public._diary_site_path_ok(name));
drop policy if exists "diary-sites: find unregistered files" on storage.objects;
create policy "diary-sites: find unregistered files" on storage.objects for select to anon, authenticated
  using (bucket_id = 'diary-sites' and public._diary_site_orphan(name));
drop policy if exists "diary-sites: remove unregistered files" on storage.objects;
create policy "diary-sites: remove unregistered files" on storage.objects for delete to anon, authenticated
  using (bucket_id = 'diary-sites' and public._diary_site_orphan(name));

-- done. Next: put your project URL and anon key into supabase-config.js (see docs/CLOUD_SYNC.md)

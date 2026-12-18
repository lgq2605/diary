/* Diary of — cloud settings. Fill in the two values below to keep every diary in your own free Supabase project (steps: docs/CLOUD_SYNC.md).

   SUPABASE_URL       Supabase dashboard -> Project Settings -> API -> "Project URL"      e.g. https://abcdefghijkl.supabase.co
   SUPABASE_ANON_KEY  the same page -> "Project API keys" -> the key labelled  anon  /  public  (starts with eyJ…, or sb_publishable_… on newer projects)

   The anon key is MEANT to be public: it is shipped to every visitor's browser. It cannot read or change anything by itself, because the database only answers
   the safe functions of supabase-schema.sql. NEVER paste the "service_role" / secret key here.

   Leave both empty and the diary still works: it is then kept in this browser only (Diary Codes, the lock and the Owner Key work the same, nothing is uploaded). */
const SUPABASE_URL = 'https://zfreqajxdoquymbrtarf.supabase.co';
const SUPABASE_ANON_KEY = 'sb_publishable_zqGZGws8VuUmMdqruTUGwQ_Nr2L8yrS';

window.DIARY_SUPABASE = { url: SUPABASE_URL.trim().replace(/\/+$/, ''), anonKey: SUPABASE_ANON_KEY.trim() };

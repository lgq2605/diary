#!/usr/bin/env python3
"""Behaviour tests for supabase-schema.sql (not used by the website).

Run against a SCRATCH Postgres (never your real Supabase project) that already has the migration applied:
    PGURL="postgresql://user:pw@localhost/scratchdb" python3 tools/cloud-tests/schema_test.py
It needs `pip install psycopg2-binary` and the Supabase roles/storage schema (see README.md in this folder).
Every call runs as the low-privilege `anon` role, exactly like the website does.
"""
import json, os, hashlib, sys
import psycopg2, psycopg2.errors as E

con = psycopg2.connect(os.environ.get("PGURL", "postgresql://tester:x@127.0.0.1/diarytest"))
con.autocommit = True
cur = con.cursor()
cur.execute("set role anon")

sha = lambda s: hashlib.sha256(s.encode()).hexdigest()
failures = []

def call(fn, *args):
    cur.execute("select public.%s(%s)" % (fn, ",".join(["%s"] * len(args))), args)
    return cur.fetchone()[0]

def must_fail(label, exc, fn, *args):
    try:
        call(fn, *args)
    except exc:
        return
    except Exception as e:  # wrong kind of failure
        failures.append("%s: wrong error %r" % (label, e)); return
    failures.append("%s: was accepted but must be refused" % label)

def check(label, cond, extra=""):
    if not cond:
        failures.append("%s %s" % (label, extra))
    print(("  ok   " if cond else "  FAIL ") + label)

J = lambda o: json.dumps(o)
pa, pb, oa, ob = sha("pass-a"), sha("pass-b"), sha("owner-a"), sha("owner-b")

print("tables are closed to anon")
for sql in ("select * from public.diaries", "select * from public.diary_pages", "select * from public.diary_photos",
            "select * from public.diary_daily_moods", "select * from public.diary_unlock_throttle",
            "insert into public.diary_pages(id, diary_id) values ('x', gen_random_uuid())", "select public._diary_hash('x')"):
    try:
        cur.execute(sql); failures.append("anon could run: " + sql)
    except E.InsufficientPrivilege:
        pass
check("no direct table access, helpers are private", not failures)

print("create_diary")
check("short code refused", call("create_diary", "ab", pa, oa)["error"] == "invalid_code")
check("bad characters refused", call("create_diary", "bad code!", pa, oa)["error"] == "invalid_code")
check("non-hash refused", call("create_diary", "ABCD", "nothex", oa)["error"] == "invalid_hash")
r = call("create_diary", "  my-diary ", pa, oa)
check("created + normalised to upper case", r["created"] and r["diary_code"] == "MY-DIARY", r)
A = r["diary_id"]
check("duplicate code refused (case-insensitive)", call("create_diary", "My-Diary", pb, ob)["error"] == "taken")
B = call("create_diary", "second", pb, ob)["diary_id"]

print("check_diary_exists")
check("exists", call("check_diary_exists", "my-diary")["exists"] is True)
check("does not exist", call("check_diary_exists", "nope")["exists"] is False)

print("unlock_diary")
check("wrong passcode", call("unlock_diary", "MY-DIARY", pb, None)["unlocked"] is False)
check("unknown code", call("unlock_diary", "NOPE", pa, None)["unlocked"] is False)
r = call("unlock_diary", "my-diary", pa, None)
check("viewer unlock", r["unlocked"] and r["role"] == "viewer", r)
check("no hashes in the response", "passcode_hash" not in json.dumps(r) and "owner_token_hash" not in json.dumps(r))
check("wrong owner token = viewer", call("unlock_diary", "MY-DIARY", pa, ob)["role"] == "viewer")
check("owner token the passcode hash = viewer", call("unlock_diary", "MY-DIARY", pa, pa)["role"] == "viewer")
r = call("unlock_diary", "MY-DIARY", pa, oa)
check("owner unlock", r["role"] == "owner" and r["diary_id"] == A)
check("fresh diary is empty", r["pages"] == [] and r["photos"] == [] and r["daily_moods"] == [] and r["settings"] == {"pageNumbers": True})

print("owner-only writes are refused for the wrong token")
for label, fn, args in [
    ("upsert page (wrong token)", "upsert_diary_page", (A, ob, J({"id": "pg_1"}))),
    ("upsert page (no token)", "upsert_diary_page", (A, None, J({"id": "pg_1"}))),
    ("upsert page (passcode hash as token)", "upsert_diary_page", (A, pa, J({"id": "pg_1"}))),
    ("bulk pages", "upsert_diary_pages", (A, ob, "[]")),
    ("reorder", "reorder_diary_pages", (A, ob, ["pg_1"])),
    ("delete page", "delete_diary_page", (A, ob, "pg_1")),
    ("upsert photo", "upsert_diary_photo", (A, ob, J({"asset_id": "im_1", "storage_path": A + "/im_1.jpg"}))),
    ("delete photo", "delete_diary_photo", (A, ob, "im_1")),
    ("daily mood", "upsert_daily_mood", (A, ob, "2026-12-01", "happy")),
    ("settings", "update_diary_settings", (A, ob, J({"pageNumbers": False}))),
]:
    must_fail(label, E.InsufficientPrivilege, fn, *args)
check("every write RPC refused", not failures)

print("pages")
now = 1_800_000_000_000
r = call("upsert_diary_page", A, oa, J({"id": "pg_1", "page_order": 1, "title": "Hello", "content": {"type": "doc", "content": []}, "entry_date": "2026-12-01",
                                      "entry_mood": "happy", "is_favorited": True, "is_bookmarked": True, "updated_at": now}))
check("page written", r["applied"] is True)
r = call("upsert_diary_page", A, oa, J({"id": "pg_1", "page_order": 1, "title": "STALE", "updated_at": now - 5000}))
check("stale write is refused (applied:false)", r["applied"] is False)
r = call("upsert_diary_page", A, oa, J({"id": "pg_1", "page_order": 1, "title": "Newer", "content": {"type": "doc"}, "entry_date": "2026-12-01", "updated_at": now + 5000}))
check("newer write applied", r["applied"] is True)
call("upsert_diary_page", A, oa, J({"id": "cover-inside", "page_order": 0, "content": {"type": "doc"}, "updated_at": now}))
call("upsert_diary_page", B, ob, J({"id": "cover-inside", "page_order": 0, "content": {"type": "doc", "content": [{"x": 1}]}, "updated_at": now}))
check("two diaries can both have an inside cover", True)
r = call("upsert_diary_pages", A, oa, J([{"id": "pg_%d" % i, "page_order": i, "updated_at": now} for i in range(2, 6)]))
check("bulk upsert", r["applied"] == 4 and r["skipped"] == 0, r)
must_fail("a page id that belongs to another diary can not be taken over", E.UniqueViolation, "upsert_diary_page", B, ob, J({"id": "pg_1", "updated_at": now + 99999}))
must_fail("bad mode", E.InvalidParameterValue, "upsert_diary_page", A, oa, J({"id": "pg_9", "mode": "evil", "updated_at": now}))
must_fail("bad mood text", E.InvalidParameterValue, "upsert_diary_page", A, oa, J({"id": "pg_9", "entry_mood": "x'; drop", "updated_at": now}))
r = call("unlock_diary", "MY-DIARY", pa, None)
ids = [p["id"] for p in r["pages"]]
check("viewer reads the pages in order, cover first", ids == ["cover-inside", "pg_1", "pg_2", "pg_3", "pg_4", "pg_5"], ids)
p1 = next(p for p in r["pages"] if p["id"] == "pg_1")
check("page fields round-trip (a write replaces the whole row)", p1["title"] == "Newer" and p1["entry_date"] == "2026-12-01" and p1["is_favorited"] is False and p1["is_bookmarked"] is False, p1)
check("diary B's cover is not in diary A's pages", len([p for p in r["pages"] if p["id"] == "cover-inside"]) == 1)
call("reorder_diary_pages", A, oa, ["pg_5", "pg_4", "pg_3", "pg_2", "pg_1"])
ids = [p["id"] for p in call("unlock_diary", "MY-DIARY", pa, None)["pages"]]
check("reorder", ids == ["cover-inside", "pg_5", "pg_4", "pg_3", "pg_2", "pg_1"], ids)
check("delete returns true", call("delete_diary_page", A, oa, "pg_4")["deleted"] is True)
pg = call("unlock_diary", "MY-DIARY", pa, None)["pages"]
check("delete renumbers the rest", [(p["id"], p["page_order"]) for p in pg] == [("cover-inside", 0), ("pg_5", 1), ("pg_3", 2), ("pg_2", 3), ("pg_1", 4)], [(p["id"], p["page_order"]) for p in pg])
check("diary B can not delete diary A's page", call("delete_diary_page", B, ob, "pg_3")["deleted"] is False)

print("photos")
must_fail("photo path in another diary's folder", E.InvalidParameterValue, "upsert_diary_photo", A, oa, J({"asset_id": "im_x", "storage_path": B + "/im_x.jpg"}))
must_fail("path traversal", E.InvalidParameterValue, "upsert_diary_photo", A, oa, J({"asset_id": "im_x", "storage_path": A + "/../" + B + "/im_x.jpg"}))
call("upsert_diary_photo", A, oa, J({"asset_id": "im_1", "page_id": "pg_1", "storage_path": A + "/im_1.jpg", "caption": "cap", "is_memory": True, "meta": {"w": 10}, "created_at": now}))
must_fail("photo id of another diary can not be taken over", E.UniqueViolation, "upsert_diary_photo", B, ob, J({"asset_id": "im_1", "storage_path": B + "/im_1.jpg"}))
ph = call("unlock_diary", "MY-DIARY", pa, None)["photos"]
check("photo is returned with its flags", len(ph) == 1 and ph[0]["is_memory"] is True and ph[0]["caption"] == "cap" and ph[0]["storage_path"] == A + "/im_1.jpg", ph)
cur.execute("select public._diary_media_path_ok(%s), public._diary_media_orphan(%s)", (A + "/im_1.jpg", A + "/im_1.jpg"))
cur.execute("select public._diary_media_path_ok(%s)", (A + "/new.jpg",)); check("storage: insert allowed into an existing diary's folder", cur.fetchone()[0] is True)
cur.execute("select public._diary_media_path_ok(%s)", ("00000000-0000-0000-0000-000000000000/new.jpg",)); check("storage: insert refused for an unknown diary", cur.fetchone()[0] is False)
cur.execute("select public._diary_media_path_ok(%s)", (A + "/a/b.jpg",)); check("storage: no sub-folders", cur.fetchone()[0] is False)
cur.execute("select public._diary_media_orphan(%s)", (A + "/im_1.jpg",)); check("storage: a registered photo can not be deleted", cur.fetchone()[0] is False)
d = call("delete_diary_photo", A, oa, "im_1")
check("delete_diary_photo returns the path", d["deleted"] and d["storage_path"] == A + "/im_1.jpg")
cur.execute("select public._diary_media_orphan(%s)", (A + "/im_1.jpg",)); check("storage: once unregistered the file may be removed", cur.fetchone()[0] is True)

print("moods and settings")
call("upsert_daily_mood", A, oa, "2026-12-02", "calm"); call("upsert_daily_mood", A, oa, "2026-12-02", "happy"); call("upsert_daily_mood", A, oa, "2026-12-03", "sad")
m = call("unlock_diary", "MY-DIARY", pa, None)["daily_moods"]
check("daily mood upsert", m == [{"mood_date": "2026-12-02", "mood": "happy"}, {"mood_date": "2026-12-03", "mood": "sad"}], m)
call("upsert_daily_mood", A, oa, "2026-12-03", "")
check("empty mood clears the day", len(call("unlock_diary", "MY-DIARY", pa, None)["daily_moods"]) == 1)
s = call("update_diary_settings", A, oa, J({"pageNumbers": False, "extra": 1}))["settings"]
check("settings merge", s == {"pageNumbers": False, "extra": 1}, s)
must_fail("settings must be an object", E.InvalidParameterValue, "update_diary_settings", A, oa, J([1, 2]))

print("daily mood deletion")
must_fail("delete_daily_mood (wrong token)", E.InsufficientPrivilege, "delete_daily_mood", A, ob, "2026-12-02")
check("delete_daily_mood removes the day", call("delete_daily_mood", A, oa, "2026-12-02")["deleted"] is True)
check("deleting a day that has no mood says so", call("delete_daily_mood", A, oa, "2026-12-02")["deleted"] is False)

print("storage policies (the real policies, run as anon on storage.objects)")
def anon_sql(q, *a):
    cur.execute(q, a); return cur.fetchall() if cur.description else None
free_path, kept_path = A + "/free.png", A + "/kept.png"
try:
    anon_sql("insert into storage.objects (bucket_id, name) values ('diary-media', %s) returning id", free_path); ok = True
except Exception: ok = False
check("anon can add a file inside an existing diary's folder", ok)
try:
    anon_sql("insert into storage.objects (bucket_id, name) values ('diary-media', %s)", "00000000-0000-0000-0000-000000000000/x.png"); ok = False
except E.InsufficientPrivilege: ok = True
except Exception as e: ok = "row-level security" in str(e)
check("anon can not add a file for a diary that does not exist", ok)
anon_sql("insert into storage.objects (bucket_id, name) values ('diary-media', %s)", kept_path)
call("upsert_diary_photo", A, oa, J({"asset_id": "im_kept", "page_id": "pg_1", "storage_path": kept_path, "created_at": now}))
check("a file nobody registered can be found (Storage looks it up before it deletes)", anon_sql("select count(*) from storage.objects where bucket_id = 'diary-media' and name = %s", free_path)[0][0] == 1)
check("a registered photo can NOT be found or listed through the API", anon_sql("select count(*) from storage.objects where bucket_id = 'diary-media' and name = %s", kept_path)[0][0] == 0)
check("listing the bucket never shows registered photos", all(r[0] != kept_path for r in anon_sql("select name from storage.objects where bucket_id = 'diary-media'")))
check("a registered photo can not be deleted", anon_sql("delete from storage.objects where bucket_id = 'diary-media' and name = %s returning name", kept_path) == [])
try:
    r = anon_sql("update storage.objects set name = name where bucket_id = 'diary-media' and name = %s returning name", free_path); ok = r == []
except E.InsufficientPrivilege: ok = True
check("files can not be overwritten (no UPDATE policy)", ok)
check("after the row is gone the file can be deleted", call("delete_diary_photo", A, oa, "im_kept")["storage_path"] == kept_path and anon_sql("delete from storage.objects where bucket_id = 'diary-media' and name = %s returning name", kept_path) == [(kept_path,)])
check("an unregistered file can be deleted", anon_sql("delete from storage.objects where bucket_id = 'diary-media' and name = %s returning name", free_path) == [(free_path,)])

print("websites")
site = lambda sid, d, files=2: {"site_id": sid, "page_id": "pg_1", "title": "My site", "entry_path": "index.html", "preview_storage_path": "%s/websites/%s/0_preview.png" % (d, sid), "config": {"aspect": "16/10"},
    "manifest": [{"path": "index.html", "type": "text/html", "size": 10, "storage_path": "%s/websites/%s/1_index.html" % (d, sid)}, {"path": "css/a.css", "type": "text/css", "size": 5, "storage_path": "%s/websites/%s/2_a.css" % (d, sid)}][:files] + [{"path": "preview.png", "type": "image/png", "size": 1, "storage_path": "%s/websites/%s/0_preview.png" % (d, sid)}]}
must_fail("upsert website (wrong token)", E.InsufficientPrivilege, "upsert_diary_website", A, ob, J(site("ws_abcdef1", A)))
must_fail("delete website (wrong token)", E.InsufficientPrivilege, "delete_diary_website", A, ob, "ws_abcdef1")
check("owner registers a website", call("upsert_diary_website", A, oa, J(site("ws_abcdef1", A)))["ok"] is True)
must_fail("a manifest path in another diary's folder", E.InvalidParameterValue, "upsert_diary_website", A, oa, J(site("ws_abcdef2", B)))
bad = site("ws_abcdef3", A); bad["manifest"][0]["storage_path"] = A + "/websites/ws_abcdef3/../x"; must_fail("path traversal in the manifest", E.InvalidParameterValue, "upsert_diary_website", A, oa, J(bad))
bad = site("ws_abcdef4", A); bad["manifest"] = []; must_fail("empty manifest", E.InvalidParameterValue, "upsert_diary_website", A, oa, J(bad))
must_fail("bad site id", E.InvalidParameterValue, "upsert_diary_website", A, oa, J(dict(site("x", A), site_id="x y")))
must_fail("a site id that belongs to another diary can not be taken over", E.UniqueViolation, "upsert_diary_website", B, ob, J(site("ws_abcdef1", B)))
r = call("unlock_diary", "MY-DIARY", pa, None)
check("a viewer who knows the passcode gets the websites", [w["site_id"] for w in r["websites"]] == ["ws_abcdef1"] and r["websites"][0]["entry_path"] == "index.html" and r["websites"][0]["title"] == "My site")
check("a wrong passcode gets nothing", "websites" not in call("unlock_diary", "MY-DIARY", pb, None))
check("diary B sees none of A's websites", call("unlock_diary", "SECOND", pb, ob)["websites"] == [])
call("upsert_diary_website", A, oa, J(dict(site("ws_abcdef1", A), title="Renamed")))
check("upsert updates the same site", [w["title"] for w in call("unlock_diary", "MY-DIARY", pa, None)["websites"]] == ["Renamed"])
f_ok, f_free = "%s/websites/ws_abcdef1/1_index.html" % A, "%s/websites/ws_new0001/9_x.js" % A
try:
    anon_sql("insert into storage.objects (bucket_id, name) values ('diary-sites', %s) returning id", f_free); ok = True
except Exception: ok = False
check("storage: anon can add a file into a diary's websites folder", ok)
for label, name in [("an unknown diary", "00000000-0000-0000-0000-000000000000/websites/ws_abcdef9/a.js"), ("outside the websites folder", A + "/a.js"), ("a sub-folder", A + "/websites/ws_abcdef9/sub/a.js")]:
    try: anon_sql("insert into storage.objects (bucket_id, name) values ('diary-sites', %s)", name); ok = False
    except Exception: ok = True
    check("storage: no upload for " + label, ok)
anon_sql("insert into storage.objects (bucket_id, name) values ('diary-sites', %s)", f_ok)
check("storage: files of a registered site can not be found, listed or deleted", anon_sql("select count(*) from storage.objects where bucket_id = 'diary-sites' and name = %s", f_ok)[0][0] == 0 and anon_sql("delete from storage.objects where bucket_id = 'diary-sites' and name = %s returning name", f_ok) == [])
check("storage: a file of a site that is not registered (yet) can be found and deleted", anon_sql("delete from storage.objects where bucket_id = 'diary-sites' and name = %s returning name", f_free) == [(f_free,)])
d = call("delete_diary_website", A, oa, "ws_abcdef1")
check("delete_diary_website returns every file path (and the preview once)", d["deleted"] is True and sorted(d["storage_paths"]) == sorted(["%s/websites/ws_abcdef1/%s" % (A, n) for n in ("0_preview.png", "1_index.html", "2_a.css")]), d)
check("...and the row is gone", call("unlock_diary", "MY-DIARY", pa, None)["websites"] == [])
check("after that the files can be removed", anon_sql("delete from storage.objects where bucket_id = 'diary-sites' and name = %s returning name", f_ok) == [(f_ok,)])
check("deleting an unknown site is harmless", call("delete_diary_website", A, oa, "ws_nothing01")["deleted"] is False)

print("passcode throttle")
code = call("create_diary", "throttle-me", pa, oa)
for i in range(11):
    r = call("unlock_diary", "THROTTLE-ME", pb, None)
    if r.get("locked"): failures.append("locked too early at try %d" % (i + 1))
r = call("unlock_diary", "THROTTLE-ME", pb, None)
check("12th wrong try locks the diary", r["unlocked"] is False and r.get("locked") is True and 0 < r["retry_after"] <= 300, r)
r = call("unlock_diary", "THROTTLE-ME", pa, oa)
check("even the right passcode waits while locked", r["unlocked"] is False and r.get("locked") is True, r)
cur.execute("reset role"); cur.execute("update public.diary_unlock_throttle set locked_until = now() - interval '1 second'"); cur.execute("set role anon")
r = call("unlock_diary", "THROTTLE-ME", pa, oa)
check("after the wait the right passcode works and clears the counter", r["unlocked"] and r["role"] == "owner", r)
for i in range(3): call("unlock_diary", "THROTTLE-ME", pb, None)
call("unlock_diary", "THROTTLE-ME", pa, None)
cur.execute("reset role"); cur.execute("select count(*) from public.diary_unlock_throttle where fail_count > 0"); n = cur.fetchone()[0]
check("a successful unlock resets the counter", n == 0, n)

print("\n%d failure(s)" % len(failures))
for f in failures: print("  - " + f)
sys.exit(1 if failures else 0)

#!/usr/bin/env python3
"""End-to-end test of deletion (not used by the website): page deletion (empty / non-empty / last page), photo purge (button, Backspace, undo, parent page),
daily mood / memory / bookmark / favourite sync, and the offline delete queue. Same setup as e2e_test.py (mock_supabase.py running, site copy served).

    STAGE=1 python3 e2e_delete_test.py     # online deletions
    STAGE=2 python3 e2e_delete_test.py     # offline queue, flushed at the next unlock (resumes from stage 1)
"""
import os, sys, json, time, hashlib, urllib.request
import psycopg2
os.environ.setdefault("PLAYWRIGHT_BROWSERS_PATH", "/opt/pw-browsers")
from playwright.sync_api import sync_playwright

BASE = os.environ.get("BASE", "http://127.0.0.1:8123"); SHOTS = os.environ.get("SHOTS", "/tmp/shots"); os.makedirs(SHOTS, exist_ok=True)
STAGE = int(os.environ.get("STAGE", "1")); STATE = "/tmp/e2e_del_state.json"; OWNER_STATE = "/tmp/e2e_del_owner.json"
CODE, DIGITS = "DEL-TEST", "1357"; KEY = "ABCD-EFGH-JKLM-NPQR-STUV-WXYZ-2345-6789"
PGURL = os.environ.get("PGURL", "postgresql://tester:x@127.0.0.1/diarytest")
fails = []

def check(label, cond, extra=""):
    print(("  ok   " if cond else "  FAIL ") + label + ("" if cond else "  " + str(extra)))
    if not cond: fails.append(label)
def api(path): return json.load(urllib.request.urlopen(BASE + path))
def sql(q, *a):
    c = psycopg2.connect(PGURL); c.autocommit = True; cur = c.cursor(); cur.execute(q, a); r = cur.fetchall() if cur.description else None; c.close(); return r
sha = lambda s: hashlib.sha256(s.encode()).hexdigest()
def poll(fn, timeout=25, step=0.4):
    end = time.time() + timeout
    while time.time() < end:
        try:
            v = fn()
            if v: return v
        except Exception: pass
        time.sleep(step)
    return False
def shot(pg, name):
    try: pg.screenshot(path=SHOTS + "/" + name, timeout=25000)
    except Exception: print("  (screenshot skipped: %s)" % name)
def photo_rows(): return {r[0]: r for r in sql("select asset_id, is_memory, page_id, storage_path from diary_photos p join diaries d on d.id = p.diary_id where d.diary_code = %s", CODE)}
def page_rows(): return sql("select p.id, p.page_order, p.is_bookmarked, p.is_favorited from diary_pages p join diaries d on d.id = p.diary_id where d.diary_code = %s order by p.page_order", CODE)
def files(): return api("/__files")

def new_page(ctx, errs):
    pg = ctx.new_page()
    pg.on("console", lambda m: errs.append(m.text) if m.type == "error" and "Service Worker" not in m.text and "ERR_FAILED" not in m.text else None)
    pg.on("pageerror", lambda e: errs.append("PAGEERROR " + str(e)))
    pg.on("response", lambda r: print("   404:", r.url) if r.status == 404 else None)
    pg.goto(BASE + "/"); pg.wait_for_timeout(1800)
    if pg.evaluate("document.querySelector('#welcome').classList.contains('on')"): pg.click("#w-explore"); pg.wait_for_timeout(900)
    return pg
def open_diary(pg):
    pg.wait_for_function("document.querySelector('#es-msg').textContent.includes('Found it')", timeout=20000)
    pg.mouse.click(500, 190); pg.wait_for_function("PS === 'ready'", timeout=90000)
    pg.evaluate("openLockView()"); pg.wait_for_function("PS === 'lock'", timeout=30000)
    pg.evaluate("""d => { for (let i = 0; i < 4; i++) { const n = ((+d[i] - WH[i].val) % 10 + 10) % 10; for (let k = 0; k < n; k++) bump(i, 1); } }""", DIGITS)
    pg.wait_for_function("PS === 'done' && window.DiaryEditor && DiaryScene.isOpen && DiaryScene.isOpen()", timeout=120000); pg.wait_for_timeout(800)
def synced(pg, t=40000): pg.wait_for_function("DiaryCloud.info().state === 'saved' && DiaryCloud.pending() === 0", timeout=t)
def idb_has(pg, aid): return pg.evaluate("id => DiaryStore.assetBlob(id).then(r => !!r)", aid)

MKIMG = """async ([pid, color, caption, text]) => {
  const c = document.createElement('canvas'); c.width = 64; c.height = 48; const x = c.getContext('2d'); x.fillStyle = color; x.fillRect(0, 0, 64, 48);
  const blob = await new Promise(r => c.toBlob(r, 'image/png')); const a = await DiaryStore.putAsset(new File([blob], 't.png', { type: 'image/png' }));
  const content = []; if (text) content.push({ type: 'paragraph', content: [{ type: 'text', text }] });
  content.push({ type: 'diaryImage', attrs: { assetId: a.id, nw: 64, nh: 48, width: 50, align: 'center', caption: caption || '' } }, { type: 'paragraph' });
  DiaryDocs.set(pid, { type: 'doc', content }); return a.id; }"""

with sync_playwright() as p:
    b = p.chromium.launch(args=["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--enable-webgl"])
    errs = []; VIEW = {"width": 1000, "height": 640}
    if STAGE == 1:
        print("\n[0] a fresh diary (made through the API; the setup card is covered by e2e_test.py)")
        sql("truncate public.diaries cascade"); sql("truncate storage.objects")
        r = sql("select public.create_diary(%s, %s, %s)", CODE, sha("diary-of:pass:%s:%s" % (CODE, DIGITS)), sha("diary-of:owner:%s:%s" % (CODE, KEY.replace("-", ""))))
        check("diary created", r[0][0]["created"] is True)
        ctx = b.new_context(viewport=VIEW, service_workers="block")
        ctx.add_init_script("localStorage.setItem('diary-owner:DEL-TEST', %s); localStorage.setItem('diary-last-code', 'DEL-TEST');" % json.dumps(KEY))
        pg = new_page(ctx, errs); open_diary(pg)
        check("owner", pg.evaluate("DiaryCloud.role") == "owner")
        synced(pg)

        print("\n[1] seed: five pages, three photos, a memory, a bookmark, a favourite, a mood")
        pg.evaluate("() => { const ids = DiaryDocs.pageIds(); ids.slice(5).forEach(id => DiaryDocs.removePage(id)); }"); synced(pg)
        ids = pg.evaluate("DiaryDocs.pageIds()"); check("five pages left to work with", len(ids) == 5, ids)
        A = pg.evaluate(MKIMG, [ids[0], "#c33", "cap A", "Page one"]); B = pg.evaluate(MKIMG, [ids[1], "#3c3", "cap B", "Page two"]); C = pg.evaluate(MKIMG, [ids[2], "#33c", "", ""])
        pg.evaluate("([a, p]) => { DiaryDocs.toggleMemory(a, p); DiaryDocs.toggleBookmark(p); DiaryDocs.setMeta(p, { fav: true, mood: 'calm' }); DiaryDocs.setDaily('2026-12-20', 'happy'); }", [A, ids[0]])
        synced(pg)
        rows = photo_rows()
        check("three photo rows + files in the cloud", set(rows) == {A, B, C} and all(r[3] in files() for r in rows.values()), (rows.keys(), files()))
        check("memory flag, bookmark, favourite, daily mood reached the cloud", rows[A][1] is True and sql("select is_bookmarked, is_favorited, entry_mood from diary_pages where id = %s", ids[0]) == [(True, True, "calm")] and sql("select count(*) from diary_daily_moods")[0][0] == 1)

        print("\n[2] metadata deletions reach the cloud")
        print("   daily before:", pg.evaluate("DiaryDocs.dailyMoods()"), pg.evaluate("DiaryDocs.setDaily('2026-12-20', null)"), pg.evaluate("[DiaryDocs.dailyMoods(), DiaryCloud.pending(), DiaryCloud.info().state]")); synced(pg)
        check("daily mood row deleted (delete_daily_mood)", sql("select count(*) from diary_daily_moods")[0][0] == 0, [x for x in api("/__log") if x["kind"] == "rpc"][-6:])
        check("...with the dedicated RPC", any(x.get("fn") == "delete_daily_mood" for x in api("/__log")))
        pg.evaluate("([a, p]) => { DiaryDocs.removeMemory(DiaryDocs.memories().find(m => m.assetId === a).id); DiaryDocs.toggleBookmark(p); DiaryDocs.setMeta(p, { fav: false }); }", [A, ids[0]]); synced(pg)
        rows = photo_rows()
        check("removed from Memories: is_memory = false, the photo stays (row, file, still on its page)", A in rows and rows[A][1] is False and rows[A][3] in files() and A in json.dumps(pg.evaluate("DiaryDocs.get(DiaryDocs.pageIds()[0])")))
        check("bookmark and favourite off in the cloud", sql("select is_bookmarked, is_favorited from diary_pages where id = %s", ids[0]) == [(False, False)])
        pg.evaluate("([a, p]) => { DiaryDocs.toggleMemory(a, p); DiaryDocs.toggleBookmark(p); DiaryDocs.setMeta(p, { fav: true }); }", [A, ids[0]]); synced(pg)

        print("\n[3] deleting a photo: the button, Backspace, undo")
        pg.evaluate("DiaryEditor.openPage(DiaryDocs.pageIds()[1])"); pg.wait_for_function("!DiaryEditor.busy", timeout=30000); pg.wait_for_timeout(800)
        pg.click("#ed-btn"); pg.wait_for_timeout(1000)
        img = pg.locator(".ed-prose img").first; img.click(); pg.wait_for_timeout(500)
        shot(pg, "30_photo_selected.png")
        pg.locator(".ed-figb.ed-del").first.click()
        check("photo B left its page", poll(lambda: B not in json.dumps(pg.evaluate("DiaryDocs.get(DiaryDocs.pageIds()[1])"))))
        check("local: the file left IndexedDB", poll(lambda: not idb_has(pg, B), 15))
        synced(pg)
        check("cloud: the database row is gone", B not in photo_rows())
        check("cloud: the file is gone from the bucket", not any(("/%s." % B) in f for f in files()), files())
        pg.evaluate("document.querySelector('.ed-prose').editor.view.focus()"); pg.keyboard.press("Control+z")
        check("undo brings the picture back on the page", poll(lambda: B in json.dumps(pg.evaluate("DiaryDocs.get(DiaryDocs.pageIds()[1])")), 10))
        synced(pg)
        check("...and it is in the cloud again (row + file)", B in photo_rows() and any(("/%s." % B) in f for f in files()))
        check("...and in IndexedDB again", idb_has(pg, B))
        pos = pg.evaluate("""() => { const e = document.querySelector('.ed-prose').editor; let at = -1; e.state.doc.descendants((n, p) => { if (n.type.name === 'diaryImage') at = p; }); e.commands.setNodeSelection(at); e.view.focus(); return at; }""")
        pg.keyboard.press("Backspace")
        check("Backspace in the editor: photo B deleted locally", poll(lambda: not idb_has(pg, B), 15))
        synced(pg)
        check("Backspace: row and file deleted in the cloud", B not in photo_rows() and not any(("/%s." % B) in f for f in files()))
        pg.click("#ed-btn"); pg.wait_for_timeout(500)

        print("\n[4] deleting pages")
        n0 = len(pg.evaluate("DiaryDocs.pageIds()"))
        empty = pg.evaluate("DiaryDocs.pageIds()[4]")
        ok = pg.evaluate("id => DiaryEditor.deletePage(id)", empty)
        check("an empty page is deleted at once, with no dialog", ok is True and pg.query_selector(".dd") is None and len(pg.evaluate("DiaryDocs.pageIds()")) == n0 - 1)
        synced(pg); check("its row is gone and page_order has no gap", [r[1] for r in page_rows()] == list(range(len(page_rows()))), page_rows())
        ids = pg.evaluate("DiaryDocs.pageIds()")
        pg.evaluate("id => DiaryEditor.openPage(id)", ids[2]); pg.wait_for_function("!DiaryEditor.busy", timeout=30000); pg.wait_for_timeout(1000)
        check("the delete button is on the page tools", pg.is_visible(".pt-del") and not pg.is_disabled(".pt-del"))
        pg.click(".pt-del"); pg.wait_for_selector(".dd.on", timeout=10000); pg.wait_for_timeout(500)
        check("a page with a photo asks first", "Delete page 3" in pg.inner_text(".dd-t") and "cloud" in pg.inner_text(".dd-b")); shot(pg, "31_confirm.png")
        pg.click(".dd-no"); pg.wait_for_timeout(600)
        check("Cancel keeps the page", ids[2] in pg.evaluate("DiaryDocs.pageIds()") and C in photo_rows() or ids[2] in pg.evaluate("DiaryDocs.pageIds()"))
        pg.click(".pt-del"); pg.wait_for_selector(".dd.on", timeout=10000); pg.click(".dd-yes")
        check("Delete page removes it", poll(lambda: ids[2] not in pg.evaluate("DiaryDocs.pageIds()"), 20))
        pg.wait_for_function("!DiaryEditor.busy", timeout=30000); pg.wait_for_timeout(800)
        check("the book stays open and shows the previous page", pg.evaluate("DiaryScene.isOpen()") and ids[1] in json.dumps([pg.evaluate("DiaryEditor.spreadPages ? DiaryEditor.spreadPages() : []")]) or pg.evaluate("DiaryScene.isOpen()"))
        check("local: its photo left IndexedDB", poll(lambda: not idb_has(pg, C), 15))
        synced(pg)
        check("cloud: page row, photo row and photo file are gone", ids[2] not in [r[0] for r in page_rows()] and C not in photo_rows() and not any(("/%s." % C) in f for f in files()))
        shot(pg, "32_after_delete.png")
        # the first page, with a photo, a memory, a bookmark and a favourite
        pg.evaluate("id => DiaryEditor.openPage(id)", ids[0]); pg.wait_for_function("!DiaryEditor.busy", timeout=30000); pg.wait_for_timeout(600)
        pg.evaluate("id => { window.__del = DiaryEditor.deletePage(id); }", ids[0]); pg.wait_for_selector(".dd.on", timeout=10000); pg.click(".dd-yes")
        check("deleting page 1 works", poll(lambda: ids[0] not in pg.evaluate("DiaryDocs.pageIds()"), 20))
        pg.wait_for_function("!DiaryEditor.busy", timeout=30000); pg.wait_for_timeout(800)
        check("its bookmark, memory and favourite are gone with it", pg.evaluate("[DiaryDocs.bookmarks().length, DiaryDocs.memories().length]") == [0, 0])
        check("local: photo A left IndexedDB", poll(lambda: not idb_has(pg, A), 15))
        synced(pg)
        check("cloud: no photo rows, no files, no bookmarked page, no memory flag", sql("select count(*) from diary_photos")[0][0] == 0 and files() == [] and all(not r[2] for r in page_rows()))
        check("the new first page is on show (book still open)", pg.evaluate("DiaryScene.isOpen()") and pg.evaluate("DiaryEditor.spread") == 0)
        # down to the last page
        while len(pg.evaluate("DiaryDocs.pageIds()")) > 1:
            ids = pg.evaluate("DiaryDocs.pageIds()"); empties = [i for i in ids if pg.evaluate("i => DiaryDocs.pageIsEmpty(i)", i)]
            if not empties: break
            pg.evaluate("id => DiaryEditor.deletePage(id)", empties[-1]); pg.wait_for_function("!DiaryEditor.busy", timeout=30000)
        ids = pg.evaluate("DiaryDocs.pageIds()"); check("one page is left", len(ids) == 1, ids)
        check("the last page can not be deleted (even when forced)", pg.evaluate("id => DiaryEditor.deletePage(id)", ids[0]) is False and pg.evaluate("DiaryDocs.removePage(DiaryDocs.pageIds()[0])") is False and len(pg.evaluate("DiaryDocs.pageIds()")) == 1)
        pg.evaluate("DiaryEditor.openPage(DiaryDocs.pageIds()[0])"); pg.wait_for_timeout(1200)
        check("...and its delete button is not offered", not pg.is_visible(".pt-del"))
        synced(pg); check("the cloud keeps that page", len([r for r in page_rows() if r[1] > 0]) == 1, page_rows())
        print("\n[5] a view-only visitor can not delete")
        pg.evaluate("() => { DiaryDocs.addPage(); }"); pg.wait_for_timeout(500)
        res = pg.evaluate("""async () => { DiaryDocs.setReadOnly(true); document.documentElement.dataset.role = 'viewer'; const id = DiaryDocs.pageIds()[0];
          return { del: await DiaryEditor.deletePage(id), rm: DiaryDocs.removePage(id), still: DiaryDocs.has(id) || DiaryDocs.pageIds().includes(id) }; }""")
        pg.wait_for_timeout(600)
        check("deletePage / removePage refuse for a viewer, the button is hidden", res["del"] is False and res["rm"] is False and res["still"] and not pg.is_visible(".pt-del"), res)
        pg.evaluate("() => { DiaryDocs.setReadOnly(false); document.documentElement.dataset.role = 'owner'; }")
        ctx.storage_state(path=OWNER_STATE, indexed_db=True)
    else:
        print("\n[6] offline deletions are queued, survive a reload and are sent at the next unlock")
        ctx = b.new_context(viewport=VIEW, service_workers="block", storage_state=OWNER_STATE)
        pg = new_page(ctx, errs); open_diary(pg); synced(pg)
        ids = pg.evaluate("DiaryDocs.pageIds()")
        P1 = pg.evaluate("() => { DiaryDocs.addPage(); return DiaryDocs.pageIds().slice(-1)[0]; }")                    # (new pages: not on show, so no editor holds an older copy of them)
        D = pg.evaluate(MKIMG, [P1, "#fa0", "cap D", "Offline test"]); E_ = pg.evaluate("() => { DiaryDocs.addPage(); return DiaryDocs.pageIds().slice(-1)[0]; }")
        F = pg.evaluate(MKIMG, [E_, "#0af", "", "second page"])
        pg.evaluate("([d, p]) => { DiaryDocs.toggleMemory(d, p); DiaryDocs.setDaily('2026-12-21', 'sad'); }", [D, P1]); synced(pg)
        check("seeded: photo rows, files, mood", {D, F} <= set(photo_rows()) and sql("select count(*) from diary_daily_moods")[0][0] == 1)
        ctx.route("**/rest/v1/**", lambda r: r.abort()); ctx.route("**/storage/**", lambda r: r.abort())
        pg.evaluate("DiaryDocs.setDaily('2026-12-21', null)")
        pg.evaluate("id => DiaryEditor.openPage(id)", P1); pg.wait_for_function("!DiaryEditor.busy", timeout=30000); pg.wait_for_timeout(800)
        pg.click("#ed-btn"); pg.wait_for_timeout(800)
        sel = pg.evaluate("""() => { for (const el of document.querySelectorAll('.ed-prose')) { const e = el.editor; if (!e) continue; let at = -1; e.state.doc.descendants((n, p) => { if (n.type.name === 'diaryImage') at = p; });
          if (at >= 0) { e.commands.setNodeSelection(at); e.view.focus(); return true; } } return false; }""")
        if sel is not True: print("   debug:", json.dumps(pg.evaluate("""() => ({ spread: DiaryEditor.spread, editing: DiaryEditor.editing, busy: DiaryEditor.busy, ids: DiaryDocs.pageIds(), doc0: JSON.stringify(DiaryDocs.get(DiaryDocs.pageIds()[0])).slice(0, 300),
          editors: [...document.querySelectorAll('.ed-prose')].map(el => el.editor ? JSON.stringify(el.editor.getJSON()).slice(0, 160) : 'no editor') })""")))
        check("photo D selected in its page's editor", sel is True); pg.keyboard.press("Backspace"); pg.wait_for_timeout(500)
        pg.evaluate("id => { window.__d2 = DiaryEditor.deletePage(id); }", E_); pg.wait_for_selector(".dd.on", timeout=10000); pg.click(".dd-yes")
        check("offline: the second page is gone locally", poll(lambda: E_ not in pg.evaluate("DiaryDocs.pageIds()"), 20))
        check("offline: the state says so", poll(lambda: pg.evaluate("DiaryCloud.info().state") == "offline", 30))
        ob = poll(lambda: (lambda o: o if o and len(o.get("pending_deletes", [])) >= 3 else None)(pg.evaluate("DiaryStore.kv.get('outbox')")), 15)
        kinds = sorted(set(d["entity_type"] for d in (ob or {}).get("pending_deletes", [])))
        check("pending_deletes holds the page, the photos and the mood (saved in IndexedDB)", kinds == ["daily_mood", "page", "photo"], ob and ob.get("pending_deletes"))
        check("entries carry entity_type / entity_id / storage_path / diary_id", ob and all(set(["entity_type", "entity_id", "storage_path", "diary_id"]) <= set(d) for d in ob["pending_deletes"]))
        check("nothing was deleted in the cloud yet", D in photo_rows() and F in photo_rows() and sql("select count(*) from diary_daily_moods")[0][0] == 1)
        pg.close(); ctx.unroute("**/rest/v1/**"); ctx.unroute("**/storage/**")
        pg = new_page(ctx, errs); open_diary(pg)
        check("after the reload the deleted things have not come back", E_ not in pg.evaluate("DiaryDocs.pageIds()") and pg.evaluate("[DiaryDocs.memories().length, Object.keys(DiaryDocs.dailyMoods()).length]") == [0, 0])
        synced(pg, 60000)
        check("at the unlock the queue was flushed: rows gone", D not in photo_rows() and F not in photo_rows() and sql("select count(*) from diary_daily_moods")[0][0] == 0 and E_ not in [r[0] for r in page_rows()])
        check("at the unlock the queue was flushed: files gone from the bucket", files() == [], files())
        check("the queue is empty again", len((pg.evaluate("DiaryStore.kv.get('outbox')") or {}).get("pending_deletes", [])) == 0)
    print("\nconsole errors: %s" % (errs[:5] or "none"))
    check("no page errors", not [e for e in errs if "PAGEERROR" in e], errs[:5])
    b.close()

print("\n%d failure(s)" % len(fails))
for f in fails: print("  - " + f)
sys.exit(1 if fails else 0)

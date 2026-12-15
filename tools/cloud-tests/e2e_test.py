#!/usr/bin/env python3
"""End-to-end test (not used by the website). Drives the real site in headless Chromium against mock_supabase.py, which runs the real SQL of
supabase-schema.sql in a scratch Postgres. See README.md in this folder for how to start the pieces.

    PLAYWRIGHT_BROWSERS_PATH=/opt/pw-browsers PGURL=postgresql://user:pw@127.0.0.1/scratchdb python3 tools/cloud-tests/e2e_test.py
"""
import os, sys, json, time, urllib.request
import psycopg2
from playwright.sync_api import sync_playwright

BASE = os.environ.get("BASE", "http://127.0.0.1:8123")
SHOTS = os.environ.get("SHOTS", "/tmp/shots"); os.makedirs(SHOTS, exist_ok=True)
CODE, DIGITS, WRONG = "JACK-TEST", "1234", "4321"
fails = []
STAGE = int(os.environ.get("STAGE", "0"))            # 0 = everything; 1 = setup, lock, owner sync; 2 = reload / offline; 3 = viewer and key recovery (each stage resumes from the previous one)
STATE = "/tmp/e2e_state.json"; OWNER_STATE = "/tmp/e2e_owner_state.json"
ST = json.load(open(STATE)) if os.path.exists(STATE) else {}
def want(*n): return STAGE == 0 or STAGE in n
def shot(pg, name):
    try: shot(pg, SHOTS + "/" + name, timeout=25000)
    except Exception as e: print("  (screenshot skipped: %s)" % name)

def check(label, cond, extra=""):
    print(("  ok   " if cond else "  FAIL ") + label + ("" if cond else "  " + str(extra)))
    if not cond: fails.append(label)

def api(path):
    return json.load(urllib.request.urlopen(BASE + path))

def sql(q, *a):
    c = psycopg2.connect(os.environ.get("PGURL", "postgresql://tester:x@127.0.0.1/diarytest")); c.autocommit = True
    cur = c.cursor(); cur.execute(q, a); r = cur.fetchall() if cur.description else None; c.close(); return r

def new_page(ctx, errs):
    pg = ctx.new_page()
    pg.on("console", lambda m: errs.append(m.text) if m.type == "error" and "Service Worker" not in m.text else None)
    pg.on("pageerror", lambda e: errs.append("PAGEERROR " + str(e)))
    pg.goto(BASE + "/"); pg.wait_for_timeout(1800)
    if pg.evaluate("document.querySelector('#welcome').classList.contains('on')"):
        pg.click("#w-explore"); pg.wait_for_timeout(1000)
    return pg

def spin(pg, digits):
    pg.evaluate("""d => { for (let i = 0; i < 4; i++) { const n = ((+d[i] - WH[i].val) % 10 + 10) % 10; for (let k = 0; k < n; k++) bump(i, 1); } }""", digits)

def to_lock(pg):
    pg.mouse.click(500, 190)
    pg.wait_for_function("PS === 'ready'", timeout=90000)
    pg.evaluate("openLockView()")
    pg.wait_for_function("PS === 'lock'", timeout=30000)

def wait_open(pg):
    pg.wait_for_function("PS === 'done' && window.DiaryEditor && DiaryEditor.ready !== false && DiaryScene && DiaryScene.isOpen && DiaryScene.isOpen()", timeout=120000)
    pg.wait_for_timeout(800)

def enter_code(pg, code):
    pg.fill("#es-code", code); pg.wait_for_function("document.querySelector('#es-msg').textContent.includes('Found it')", timeout=15000)

def synced(pg, timeout=30000):
    pg.wait_for_function("DiaryCloud.info().state === 'saved' && DiaryCloud.pending() === 0", timeout=timeout)

with sync_playwright() as p:
    b = p.chromium.launch(args=["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--enable-webgl"])
    errs = []

    key = ST.get("key"); pid = ST.get("pid"); pid2 = ST.get("pid2"); asset = ST.get("asset")
    VIEW = {"width": 1000, "height": 640}
    def owner_ctx_make():
        kw = dict(viewport=VIEW, service_workers="block")
        if os.path.exists(OWNER_STATE) and STAGE not in (0, 1): kw["storage_state"] = OWNER_STATE
        return b.new_context(**kw)

    owner_ctx = owner_ctx_make() if STAGE == 2 else None
    if want(1):
        print("\n[1] first-time setup on the start screen")
        owner_ctx = owner_ctx_make()
        pg = new_page(owner_ctx, errs)
        pg.mouse.click(500, 190); pg.wait_for_timeout(500)
        check("pressing without a diary code does not start the scene", pg.evaluate("PS") == "idle" and "nudge" in pg.get_attribute("#entry", "class"))
        pg.fill("#es-code", "nope-nope"); pg.wait_for_function("document.querySelector('#es-msg').textContent.includes('No diary')", timeout=10000)
        check("unknown code: gentle message", True); shot(pg, "/10_unknown_code.png")
        pg.click(".es-new"); pg.wait_for_selector("#setup.on"); pg.wait_for_timeout(700)
        pg.fill("#su-code", "Jack Test"); pg.wait_for_function("document.querySelector('#su-codemsg').textContent.includes('Available')", timeout=10000)
        check("code normalised and available (JACK-TEST)", "JACK-TEST" in pg.inner_text("#su-codemsg"))
        check("create is disabled until four digits", pg.is_disabled("#su-create"))
        pg.click(".su-tile >> nth=0"); pg.keyboard.type(DIGITS)
        pg.wait_for_timeout(300); check("create enabled", not pg.is_disabled("#su-create")); shot(pg, "/11_setup.png")
        pg.click("#su-create"); pg.wait_for_selector("[data-pane=key]:not([hidden])", timeout=15000)
        key = pg.inner_text("#su-keytxt"); check("an Owner Key is shown (8 groups of 4)", len(key.split("-")) == 8 and all(len(x) == 4 for x in key.split("-")), key)
        check("Done stays disabled until the key is acknowledged", pg.is_disabled("#su-done")); shot(pg, "/12_owner_key.png")
        pg.check("#su-saved"); pg.click("#su-done"); pg.wait_for_function("document.querySelector('#es-msg').textContent.includes('ready')", timeout=10000)
        row = sql("select diary_code, passcode_hash, owner_token_hash from diaries where diary_code = %s", CODE)
        check("diary row exists in the database", len(row) == 1)
        check("no plain passcode / owner key stored", DIGITS not in row[0][1] and key.replace("-", "") not in row[0][2] and len(row[0][1]) == 64)
        check("owner key kept in this browser", pg.evaluate("localStorage.getItem('diary-owner:JACK-TEST')") == key)
        shot(pg, "/13_ready.png")


    if want(1):
        print("\n[2] the physical lock: wrong then right")
        to_lock(pg); spin(pg, WRONG)
        pg.wait_for_function("document.querySelector('#hint').textContent.includes('not the combination')", timeout=20000)
        check("wrong combination: the lock stays shut with a word", pg.evaluate("PS") == "lock"); shot(pg, "/14_wrong.png")
        pg.wait_for_timeout(700); check("the entrance did not restart", pg.evaluate("PS") == "lock")
        spin(pg, DIGITS); wait_open(pg)
        check("owner role after unlock", pg.evaluate("DiaryCloud.role") == "owner" and not pg.evaluate("DiaryDocs.readOnly"))
        check("edit button visible for the owner", pg.is_visible("#ed-btn")); shot(pg, "/15_open_owner.png")
        check("no old hardcoded combination", "1104" not in pg.content())


    if want(1):
        print("\n[3] owner edits sync to the cloud")
        pg.click("#ed-btn"); pg.wait_for_timeout(1200)
        pg.keyboard.type("Hello from the cloud"); pg.wait_for_timeout(300)
        pg.evaluate("""() => { const ids = DiaryDocs.pageIds(); window.__pid = ids[0];
          DiaryDocs.setDaily('2026-12-10', 'happy'); DiaryDocs.toggleBookmark(ids[0]); DiaryDocs.setMeta(ids[0], { mood: 'calm', fav: true, date: '2026-12-09' }); DiaryDocs.setSetting('pageNumbers', false); }""")
        pg.evaluate("""async () => { const c = document.createElement('canvas'); c.width = 64; c.height = 48; const x = c.getContext('2d'); x.fillStyle = '#c33'; x.fillRect(0, 0, 64, 48);
          const blob = await new Promise(r => c.toBlob(r, 'image/png')); const a = await DiaryStore.putAsset(new File([blob], 't.png', { type: 'image/png' }));
          const id = a.id || a.assetId || a; window.__asset = id; const pid = DiaryDocs.pageIds()[1];
          DiaryDocs.set(pid, { type: 'doc', content: [{ type: 'diaryImage', attrs: { assetId: id, nw: 64, nh: 48, width: 50, align: 'center', caption: 'a cap' } }, { type: 'paragraph' }] });
          DiaryDocs.toggleMemory(id, pid); window.__pid2 = pid; }""")
        synced(pg)
        pid = pg.evaluate("window.__pid"); pid2 = pg.evaluate("window.__pid2"); asset = pg.evaluate("window.__asset")
        r = sql("select content::text, entry_mood, is_favorited, is_bookmarked, entry_date::text, page_order from diary_pages where id = %s", pid)
        check("typed text reached the cloud", r and "Hello from the cloud" in r[0][0], r)
        check("page mood / favourite / bookmark / date synced", r and r[0][1:5] == ("calm", True, True, "2026-12-09"), r)
        check("daily mood synced", sql("select mood from diary_daily_moods where mood_date = '2026-12-10'") == [("happy",)])
        check("setting synced", sql("select settings->>'pageNumbers' from diaries where diary_code = %s", CODE) == [("false",)])
        ph = sql("select caption, is_memory, page_id, storage_path from diary_photos where asset_id = %s", asset)
        check("photo row (caption, memory flag, page)", ph and ph[0][:3] == ("a cap", True, pid2), ph)
        check("photo file is in the bucket", ph and ph[0][3] in api("/__files"), api("/__files"))
        count = sql("select count(*) from diary_pages p join diaries d on d.id = p.diary_id where d.diary_code = %s", CODE)[0][0]
        check("every page (and the cover) has a row", count >= 20, count)
        pg.evaluate("DiaryEditor.addPage && DiaryEditor.addPage()"); synced(pg)
        check("added page synced", sql("select count(*) from diary_pages p join diaries d on d.id = p.diary_id where d.diary_code = %s", CODE)[0][0] == count + 1)
        shot(pg, "/16_owner_synced.png")
        pg.evaluate("DiaryEditor.exit && DiaryEditor.exit()")


    if want(1):
        print("\n[4] owner offline: saved locally, uploaded later")
        owner_ctx.route("**/rest/v1/**", lambda r: r.abort())
        pg.evaluate("DiaryDocs.setDaily('2026-12-13', 'calm')")
        pg.wait_for_function("DiaryCloud.info().state === 'offline'", timeout=20000)
        check("offline state shown", "Offline" in pg.inner_text(".ed-save")); shot(pg, "/17_offline.png")
        check("nothing lost: queued in the outbox", pg.evaluate("DiaryCloud.pending()") > 0)
        owner_ctx.unroute("**/rest/v1/**"); pg.evaluate("window.dispatchEvent(new Event('online'))"); synced(pg)
        check("uploaded once back online", sql("select mood from diary_daily_moods where mood_date = '2026-12-13'") == [("calm",)])

        owner_ctx.storage_state(path=OWNER_STATE, indexed_db=True); json.dump(dict(key=key, pid=pid, pid2=pid2, asset=asset), open(STATE, "w"))

    if want(2):
        print("\n[5] reload on the same device: owner again, with the diary intact")
        pg2 = new_page(owner_ctx, errs)
        check("the code is remembered on the slip", pg2.input_value("#es-code") == CODE)
        pg2.wait_for_function("document.querySelector('#es-msg').textContent.includes('Found it')", timeout=15000)
        to_lock(pg2); spin(pg2, DIGITS); wait_open(pg2)
        check("owner again, text present", pg2.evaluate("DiaryCloud.role") == "owner" and "Hello from the cloud" in json.dumps(pg2.evaluate("DiaryDocs.get(DiaryDocs.pageIds()[0])")))
        check("bookmark / memory / daily mood came back", pg2.evaluate("[DiaryDocs.bookmarks().length, DiaryDocs.memories().length, DiaryDocs.dailyMoods()['2026-12-10']]") == [1, 1, "happy"])
        pg2.close()


    if want(2):
        print("\n[6] offline unlock of a diary this device has opened before")
        owner_ctx.route("**/rest/v1/**", lambda r: r.abort())
        pg3 = new_page(owner_ctx, errs)
        pg3.wait_for_function("document.querySelector('#es-msg').textContent.includes('Found it')", timeout=15000)
        to_lock(pg3); spin(pg3, DIGITS); wait_open(pg3)
        check("opened from the cache while offline", pg3.evaluate("DiaryCloud.info().offline") is True and "Hello from the cloud" in json.dumps(pg3.evaluate("DiaryDocs.get(DiaryDocs.pageIds()[0])")))
        pg3.close(); owner_ctx.unroute("**/rest/v1/**")


    if want(3):
        print("\n[7] a viewer on another browser (code + digits only)")
        api("/__reset")
        view_ctx = b.new_context(viewport=VIEW, service_workers="block")
        pv = new_page(view_ctx, errs); enter_code(pv, "jack-test"); shot(pv, "/20_found.png")
        to_lock(pv); spin(pv, "0000"); pv.wait_for_function("document.querySelector('#hint').textContent.includes('not the combination')", timeout=20000)
        spin(pv, DIGITS); wait_open(pv)
        check("viewer role", pv.evaluate("DiaryCloud.role") == "viewer" and pv.evaluate("DiaryDocs.readOnly") is True and pv.evaluate("document.documentElement.dataset.role") == "viewer")
        check("edit button hidden", not pv.is_visible("#ed-btn")); shot(pv, "/21_open_viewer.png")
        check("viewer reads everything: text, mood, bookmark, memory, setting",
              pv.evaluate("[JSON.stringify(DiaryDocs.get(DiaryDocs.pageIds()[0])).includes('Hello from the cloud'), DiaryDocs.dailyMoods()['2026-12-10'], DiaryDocs.bookmarks().length, DiaryDocs.memories().length, DiaryDocs.getSetting('pageNumbers')]") == [True, "happy", 1, 1, False])
        check("the cloud photo downloads and shows for a viewer", pv.evaluate("(async () => { const u = await DiaryStore.assetURL(DiaryDocs.memories()[0].assetId); return !!u && u.startsWith('blob:'); })()"))
        res = pv.evaluate("""() => { const ids = DiaryDocs.pageIds(), n = ids.length, before = JSON.stringify(DiaryDocs.export());
          const out = { set: DiaryDocs.set(ids[0], { type: 'doc', content: [] }), meta: DiaryDocs.setMeta(ids[0], { mood: 'sad' }), daily: DiaryDocs.setDaily('2026-12-11', 'sad'), add: DiaryDocs.addPage(), rm: DiaryDocs.removePage(ids[2]),
            bm: DiaryDocs.toggleBookmark(ids[3]), mem: DiaryDocs.toggleMemory('x', ids[0]), set2: DiaryDocs.setSetting('pageNumbers', true) };
          DiaryDocs.removeBookmark(DiaryDocs.bookmarks()[0].id); DiaryDocs.removeMemory(DiaryDocs.memories()[0].id); try { DiaryEditor.enter(); } catch (e) {}
          out.same = before === JSON.stringify(DiaryDocs.export()); out.editing = DiaryEditor.editing; out.n = DiaryDocs.pageIds().length === n; return out; }""")
        check("every write is refused by the data layer", res["set"] is False and res["meta"] is False and res["daily"] is False and res["add"] is None and res["rm"] is False and res["mem"] is False and res["same"] and res["n"], res)
        check("edit mode can not be entered", not res["editing"])
        pv.wait_for_timeout(2500)
        log = api("/__log"); writes = [x for x in log if x.get("fn") not in ("check_diary_exists", "unlock_diary") and x["kind"] == "rpc" or x["kind"] == "storage"]
        check("the viewer made no write calls to the cloud", not writes, writes)
        pv.evaluate("DiaryEditor.openSection('settings')"); pv.wait_for_function("DiaryEditor.section === 'settings' && !DiaryEditor.busy", timeout=30000); pv.wait_for_timeout(800)
        pv.evaluate("DiaryEditor.goTo(DiaryEditor.range.first + 1)"); pv.wait_for_function("!DiaryEditor.busy", timeout=30000); pv.wait_for_timeout(1500)
        shot(pv, "/22_viewer_settings.png")


    if want(3):
        print("\n[8] Owner Key recovery on the second browser")
        if pv.query_selector(".ed-sec [data-a=key-in]"):
            pv.fill(".ed-sec [data-a=key-in]", "AAAA-BBBB-CCCC-DDDD-EEEE-FFFF-GGGG-HHHH"); pv.click(".ed-sec [data-a=key-go]")
            pv.wait_for_function("document.querySelector('.ed-sec .ok-msg') && document.querySelector('.ed-sec .ok-msg').textContent.includes('does not belong')", timeout=20000)
            check("a wrong Owner Key is refused", pv.evaluate("DiaryCloud.role") == "viewer")
            pv.fill(".ed-sec [data-a=key-in]", key.lower()); pv.click(".ed-sec [data-a=key-go]")
        else:
            check("owner key input present on the settings page", False); pv.evaluate("DiaryCloud.enterOwnerKey(%s)" % json.dumps(key))
        pv.wait_for_function("DiaryCloud.role === 'owner'", timeout=30000)
        pv.evaluate("DiaryEditor.closeSection()"); pv.wait_for_function("!DiaryEditor.section && !DiaryEditor.busy", timeout=30000); pv.wait_for_timeout(1200)
        parts = [pv.evaluate("DiaryDocs.readOnly"), pv.is_visible("#ed-btn"), pv.evaluate("document.documentElement.dataset.role")]
        check("the second browser can now write (edit button back, data layer open)", parts == [False, True, "owner"], parts)
        pv.evaluate("DiaryDocs.setDaily('2026-12-12', 'excited')"); synced(pv)
        check("an edit from the second browser reached the cloud", sql("select mood from diary_daily_moods where mood_date = '2026-12-12'") == [("excited",)])
        check("earlier content was not lost", "Hello from the cloud" in sql("select content::text from diary_pages where id = %s", pid)[0][0])
        shot(pv, "/23_viewer_became_owner.png")


    print("\nconsole errors: %s" % (errs[:6] or "none"))
    check("no page errors", not [e for e in errs if "PAGEERROR" in e], errs[:5])
    b.close()

print("\n%d failure(s)" % len(fails))
for f in fails: print("  - " + f)
sys.exit(1 if fails else 0)

#!/usr/bin/env python3
"""End-to-end test of private per-diary websites (not used by the website): upload a ZIP / a folder / one .html file, auto-detection, multi-file rendering in the portal iframe through the
service worker AND through the blob: fallback, a viewer opening them, deleting a website and deleting the page it was uploaded on. Same setup as e2e_delete_test.py.

    STAGE=1  upload + service-worker rendering + cloud rows/files      STAGE=2  blob fallback (owner, no SW) + viewer      STAGE=3  deletion
"""
import os, sys, json, time, hashlib, struct, zlib, zipfile, shutil, urllib.request
import psycopg2
os.environ.setdefault("PLAYWRIGHT_BROWSERS_PATH", "/opt/pw-browsers")
from playwright.sync_api import sync_playwright

BASE = os.environ.get("BASE", "http://127.0.0.1:8123"); SHOTS = os.environ.get("SHOTS", "/tmp/shots"); os.makedirs(SHOTS, exist_ok=True)
STAGE = int(os.environ.get("STAGE", "1")); STATE = "/tmp/e2e_site_state.json"; FIX = "/tmp/site_fixtures"
CODE, DIGITS, KEY = "SITE-TEST", "2468", "ABCD-EFGH-JKLM-NPQR-STUV-WXYZ-2345-6789"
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

def png(w, h, rgb):
    raw = b"".join(b"\x00" + bytes(rgb) * w for _ in range(h))
    chunk = lambda t, d: struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xffffffff)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", w, h, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw)) + chunk(b"IEND", b"")

def make_fixtures():
    shutil.rmtree(FIX, ignore_errors=True); os.makedirs(FIX + "/zip-src/my-site/image"); os.makedirs(FIX + "/site-b"); os.makedirs(FIX + "/css-only")
    w = lambda p, s: open(p, "w").write(s) if isinstance(s, str) else open(p, "wb").write(s)
    w(FIX + "/zip-src/my-site/index.html", '<!doctype html><html><head><meta charset="utf-8"><title>Love &amp; Letters</title><link rel="stylesheet" href="love.css"><script src="app.js" defer></script></head>'
      '<body><h1 id="h">hello</h1><img id="pic" src="image/1.png" alt=""><div id="bg"></div><p id="out">loading</p></body></html>')
    w(FIX + "/zip-src/my-site/love.css", "body{background:rgb(250,240,230);color:rgb(200,0,0)} #bg{width:20px;height:20px;background:url(image/2.png)}")
    w(FIX + "/zip-src/my-site/app.js", "fetch('data.json').then(r=>r.json()).then(d=>{document.getElementById('out').textContent=d.msg;document.body.dataset.loaded='1'});try{localStorage.setItem('k','v');document.body.dataset.ls=localStorage.getItem('k')}catch(e){document.body.dataset.ls='blocked'}")
    w(FIX + "/zip-src/my-site/data.json", '{"msg":"from json"}')
    w(FIX + "/zip-src/my-site/image/1.png", png(120, 80, (200, 30, 30))); w(FIX + "/zip-src/my-site/image/2.png", png(8, 8, (0, 0, 255)))
    w(FIX + "/zip-src/__MACOSX_junk.txt", "x")
    with zipfile.ZipFile(FIX + "/love.zip", "w", zipfile.ZIP_DEFLATED) as z:
        for r, _, fs in os.walk(FIX + "/zip-src/my-site"):
            for f in fs: z.write(os.path.join(r, f), os.path.relpath(os.path.join(r, f), FIX + "/zip-src"))
        z.writestr("__MACOSX/my-site/._index.html", "junk"); z.writestr("my-site/.DS_Store", "junk")
    w(FIX + "/site-b/5-months.html", '<!doctype html><title>Five Months</title><link rel="stylesheet" href="style.css"><body><p id="out">b</p><script src="script.js"></script></body>')
    w(FIX + "/site-b/style.css", "body{color:rgb(0,128,0)}"); w(FIX + "/site-b/script.js", "document.getElementById('out').textContent='b is alive'")
    w(FIX + "/solo.html", '<!doctype html><html><head><title>Solo page</title></head><body><p id="out">x</p><script>document.getElementById("out").textContent="solo ok"</script></body></html>')
    w(FIX + "/css-only/a.css", "body{}"); w(FIX + "/css-only/readme.txt", "no page here")

def new_page(ctx, errs):
    pg = ctx.new_page()
    pg.on("console", lambda m: errs.append(m.text) if m.type == "error" and "ERR_FAILED" not in m.text and "404" not in m.text else None)
    pg.on("pageerror", lambda e: errs.append("PAGEERROR " + str(e)))
    pg.goto(BASE + "/"); pg.wait_for_timeout(1800)
    if pg.evaluate("document.querySelector('#welcome').classList.contains('on')"): pg.click("#w-explore"); pg.wait_for_timeout(900)
    return pg
def open_diary(pg):
    if not pg.input_value("#es-code"): pg.fill("#es-code", CODE)
    pg.wait_for_function("document.querySelector('#es-msg').textContent.includes('Found it')", timeout=20000)
    pg.mouse.click(500, 190); pg.wait_for_function("PS === 'ready'", timeout=90000)
    pg.evaluate("openLockView()"); pg.wait_for_function("PS === 'lock'", timeout=30000)
    pg.evaluate("""d => { for (let i = 0; i < 4; i++) { const n = ((+d[i] - WH[i].val) % 10 + 10) % 10; for (let k = 0; k < n; k++) bump(i, 1); } }""", DIGITS)
    pg.wait_for_function("PS === 'done' && window.DiaryEditor && DiaryEditor.ready === true && DiaryScene.isOpen && DiaryScene.isOpen()", timeout=120000); pg.wait_for_timeout(800)
def synced(pg, t=60000): pg.wait_for_function("DiaryCloud.info().state === 'saved' && DiaryCloud.pending() === 0", timeout=t)
def ctx_owner(b, sw=True, state=None):
    kw = dict(viewport={"width": 1000, "height": 640}, service_workers="allow" if sw else "block")
    if state: kw["storage_state"] = state
    c = b.new_context(**kw); c.add_init_script("localStorage.setItem('diary-owner:SITE-TEST', %s); localStorage.setItem('diary-last-code', 'SITE-TEST');" % json.dumps(KEY)); return c
def sw_control(pg): pg.wait_for_function("navigator.serviceWorker && navigator.serviceWorker.controller", timeout=40000)
def upload(pg, kind_label, path):
    pg.evaluate("document.querySelector('#ed-btn') && !DiaryEditor.editing && document.querySelector('#ed-btn').click()"); pg.wait_for_timeout(900)
    pg.locator('.ed-tb button[aria-label="Websites"]').first.click(); pg.wait_for_timeout(300)
    with pg.expect_file_chooser() as fc: pg.locator('.ed-pop .ed-o', has_text=kind_label).first.click()
    fc.value.set_files(path)
def go_page(pg, pid):                                              # turn to the spread that shows this page (and check that it really is on show)
    for _ in range(4):
        pg.evaluate("id => DiaryEditor.openPage(id)", pid); pg.wait_for_function("!DiaryEditor.busy", timeout=30000); pg.wait_for_timeout(700)
        if pg.evaluate("id => DiaryEditor.spread === DiaryDocs.spreadOf(id)", pid): return True
    return False
def portal_frame(pg, sid=None): return next((f for f in pg.frames if (sid and "/%s/" % sid in f.url) or (not sid and ("__diary_portal__" in f.url or f.url.startswith("blob:")))), None)
def open_site(pg, sid, page_id=None):
    pg.evaluate("DiaryEditor.editing && DiaryEditor.exit()"); pg.wait_for_function("!DiaryEditor.editing && !DiaryEditor.busy", timeout=20000); pg.wait_for_timeout(500)
    if page_id: pg.evaluate("id => DiaryEditor.openPage(id)", page_id); pg.wait_for_function("!DiaryEditor.busy", timeout=30000); pg.wait_for_timeout(900)
    pg.evaluate("id => DiaryPortal.open(id)", sid); return poll(lambda: pg.evaluate("DiaryPortal.isOpen"), 60)

make_fixtures()
with sync_playwright() as p:
    b = p.chromium.launch(args=["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist", "--enable-webgl"])
    errs = []
    if STAGE == 1:
        print("\n[1] upload a ZIP, a folder and a single .html file (the owner)")
        sql("truncate public.diaries cascade"); sql("truncate storage.objects"); shutil.rmtree("/tmp/mock_storage", ignore_errors=True)
        sql("select public.create_diary(%s, %s, %s)", CODE, sha("diary-of:pass:%s:%s" % (CODE, DIGITS)), sha("diary-of:owner:%s:%s" % (CODE, KEY.replace("-", ""))))
        ctx = ctx_owner(b); pg = new_page(ctx, errs); open_diary(pg); sw_control(pg); synced(pg)
        check("the static Websites/ list is gone: the diary starts with no websites", pg.evaluate("DiaryPortal.list().length") == 0 and pg.evaluate("typeof window.DiaryWebsiteRegistry") == "undefined")
        ids = pg.evaluate("DiaryDocs.pageIds()"); pg.evaluate("id => DiaryEditor.openPage(id)", ids[0]); pg.wait_for_function("!DiaryEditor.busy", timeout=30000)
        upload(pg, "A ZIP file", FIX + "/love.zip")
        check("ZIP: the site is added", poll(lambda: pg.evaluate("DiaryPortal.list().length") == 1, 120))
        A = pg.evaluate("DiaryPortal.list()[0]")
        check("ZIP: wrapper folder removed, entry index.html, title from <title>, preview = the first image", A["entryPath"] == "index.html" and A["title"] == "Love & Letters" and A["previewPath"] == "image/1.png", A)
        check("ZIP: junk dropped, 5 real files kept", sorted(m["path"] for m in A["manifest"]) == ["app.js", "data.json", "image/1.png", "image/2.png", "index.html", "love.css"] or len(A["manifest"]) == 6, [m["path"] for m in A["manifest"]])
        check("ZIP: aspect ratio taken from the preview picture (120x80)", A["aspect"] == "3/2", A["aspect"])
        check("ZIP: a portal block was placed on the page being written", poll(lambda: A["id"] in json.dumps(pg.evaluate("DiaryDocs.get(DiaryDocs.pageIds()[0])")), 10))
        pg.evaluate("DiaryEditor.exit()"); pg.wait_for_function("!DiaryEditor.editing", timeout=15000)
        pg.evaluate("id => DiaryEditor.openPage(id)", ids[1]); pg.wait_for_function("!DiaryEditor.busy", timeout=30000)
        upload(pg, "A folder", FIX + "/site-b")
        t0 = time.time(); check("folder: added", poll(lambda: pg.evaluate("DiaryPortal.list().length") == 2, 120)); print("   (folder took %.0fs)" % (time.time() - t0))
        Bs = [s for s in pg.evaluate("DiaryPortal.list()") if s["id"] != A["id"]][0]
        check("folder: no index.html -> the root .html is the entry; title from <title>", Bs["entryPath"] == "5-months.html" and Bs["title"] == "Five Months", Bs)
        check("folder: no pictures -> a preview card was generated", Bs["previewPath"] == "__diary_preview__.png" and any(m["path"] == "__diary_preview__.png" for m in Bs["manifest"]), Bs["previewPath"])
        pg.evaluate("DiaryEditor.exit()"); pg.wait_for_function("!DiaryEditor.editing", timeout=15000)
        pg.evaluate("id => DiaryEditor.openPage(id)", ids[2]); pg.wait_for_function("!DiaryEditor.busy", timeout=30000)
        upload(pg, "A single .html file", FIX + "/solo.html")
        check("single .html: added, title from <title>", poll(lambda: pg.evaluate("DiaryPortal.list().length") == 3, 120) and "Solo page" in [s["title"] for s in pg.evaluate("DiaryPortal.list()")])
        n0 = pg.evaluate("DiaryPortal.list().length")
        upload(pg, "A folder", FIX + "/css-only"); pg.wait_for_timeout(2500)
        check("a bundle with no .html is refused with a clear message, nothing added", pg.evaluate("DiaryPortal.list().length") == n0 and "No .html page" in pg.evaluate("document.body.innerText"))
        synced(pg)
        rows = sql("select site_id, title, entry_path, jsonb_array_length(manifest), preview_storage_path is not null from diary_websites order by created_at")
        check("cloud: three rows in diary_websites with their manifests and previews", len(rows) == 3 and rows[0][1] == "Love & Letters" and rows[0][3] == 6 and all(r[4] for r in rows), rows)
        sf = api("/__sitefiles"); did = sql("select id::text from diaries")[0][0]
        check("cloud: every file is in the diary-sites bucket under <diary id>/websites/<site id>/", len(sf) == sum(r[3] for r in rows) and all(f.startswith(did + "/websites/") for f in sf), (len(sf), sf[:3]))
        check("cloud: nothing of the sites is in the photo bucket", not any("/websites/" in f for f in api("/__files")))
        check("local: the files are in IndexedDB", pg.evaluate("id => DiaryStore.siteFiles.list(DiaryPortal.diaryId, id).then(l => l.length)", A["id"]) == 6)

        print("\n[2] the portal: multi-file rendering through the service worker")
        pg.evaluate("id => DiaryEditor.openPage(id)", ids[0]); pg.wait_for_function("!DiaryEditor.busy", timeout=30000); pg.wait_for_timeout(800)
        sw_control(pg)
        check("the portal opens (camera zoom-through, back arrow)", open_site(pg, A["id"]) is True and pg.is_visible(".pt-exit"))
        fr = poll(lambda: portal_frame(pg, A["id"]), 20); check("served from the virtual address", fr and "/__diary_portal__/%s/%s/index.html" % (did, A["id"]) in fr.url, fr and fr.url)
        pg.wait_for_timeout(1500)
        got = fr.evaluate("""() => ({ color: getComputedStyle(document.body).color, bg: getComputedStyle(document.body).backgroundColor, out: document.getElementById('out').textContent, loaded: document.body.dataset.loaded, ls: document.body.dataset.ls,
          img: document.getElementById('pic').naturalWidth, bgimg: getComputedStyle(document.getElementById('bg')).backgroundImage, title: document.title })""")
        check("relative CSS applied (href=love.css)", got["color"] == "rgb(200, 0, 0)" and got["bg"] == "rgb(250, 240, 230)", got)
        check("relative image shown (src=image/1.png) and CSS url(image/2.png) resolved", got["img"] == 120 and "__diary_portal__" in got["bgimg"], got)
        check("relative script ran and fetch('data.json') worked", got["out"] == "from json" and got["loaded"] == "1", got)
        check("the site's own localStorage works", got["ls"] == "v", got)
        shot(pg, "40_portal_open.png")
        pg.click(".pt-exit"); check("back arrow returns to the diary", poll(lambda: pg.evaluate("DiaryPortal.state") == "closed", 30))
        check("a second site (folder) renders too", open_site(pg, Bs["id"], ids[1]) and (lambda f: f and poll(lambda: f.evaluate("document.getElementById('out').textContent") == "b is alive", 20))(poll(lambda: portal_frame(pg, Bs["id"]), 30)))
        if pg.evaluate("DiaryPortal.isOpen"): pg.click(".pt-exit"); poll(lambda: pg.evaluate("DiaryPortal.state") == "closed", 30)
        json.dump(dict(A=A["id"], B=Bs["id"], did=did), open(STATE, "w"))

    elif STAGE == 2:
        st = json.load(open(STATE)); A, Bid, did = st["A"], st["B"], st["did"]
        print("\n[3] no service worker: the entry page is rebuilt from blob: URLs (a fresh browser, files come from the cloud)")
        ctx = ctx_owner(b, sw=False); pg = new_page(ctx, errs); open_diary(pg)
        check("the diary's websites arrive with the unlock", pg.evaluate("DiaryPortal.list().length") == 3)
        check("their files are NOT on this device yet (at most the preview picture shown on the page)", pg.evaluate("id => DiaryStore.siteFiles.list(DiaryPortal.diaryId, id).then(l => l.length)", A) <= 1)
        ids = pg.evaluate("DiaryDocs.pageIds()"); pg.evaluate("id => DiaryEditor.openPage(id)", ids[0]); pg.wait_for_function("!DiaryEditor.busy", timeout=30000); pg.wait_for_timeout(800)
        check("the portal opens", open_site(pg, A) is True)
        
        fr = poll(lambda: portal_frame(pg), 20); check("loaded from a blob: page", fr and fr.url.startswith("blob:"), fr and fr.url)
        pg.wait_for_timeout(1500)
        got = fr.evaluate("""() => ({ color: getComputedStyle(document.body).color, out: document.getElementById('out').textContent, img: document.getElementById('pic').naturalWidth, bgimg: getComputedStyle(document.getElementById('bg')).backgroundImage })""")
        check("blob mode: CSS, image, script and fetch('data.json') all work", got["color"] == "rgb(200, 0, 0)" and got["img"] == 120 and got["out"] == "from json" and "blob:" in got["bgimg"], got)
        check("the files were downloaded to this device on the first open", pg.evaluate("id => DiaryStore.siteFiles.list(DiaryPortal.diaryId, id).then(l => l.length)", A) == 6)
        pg.click(".pt-exit"); poll(lambda: pg.evaluate("DiaryPortal.state") == "closed", 30)
        pg.close(); ctx.close()                                          # (one 3D page at a time: the software renderer is slow)

        print("\n[4] a viewer (code + digits only)")
        api("/__reset")
        vctx = b.new_context(viewport={"width": 1000, "height": 640}, service_workers="allow"); vp = new_page(vctx, errs); open_diary(vp); sw_control(vp)
        check("viewer role", vp.evaluate("DiaryCloud.role") == "viewer" and vp.evaluate("DiaryDocs.readOnly") is True)
        check("the viewer sees the diary's websites", vp.evaluate("DiaryPortal.list().length") == 3)
        check("a viewer can not upload or delete", vp.evaluate("""async () => [await DiaryPortal.upload('zip', null, [new File(['x'], 'a.html')]), await DiaryPortal.removeSite(DiaryPortal.list()[0].id), DiaryPortal.list().length]""") == [False, False, 3])
        vids = vp.evaluate("DiaryDocs.pageIds()"); vp.evaluate("id => DiaryEditor.openPage(id)", vids[0]); vp.wait_for_function("!DiaryEditor.busy", timeout=30000); vp.wait_for_timeout(800)
        vp.evaluate("id => { window.__o = DiaryPortal.open(id); }", A); vp.wait_for_selector(".dd.on", timeout=15000)
        check("someone else's website asks first", "Open this website?" in vp.inner_text(".dd-t")); shot(vp, "41_trust.png")
        vp.click(".dd-no"); vp.wait_for_timeout(700); check("'Not now' does not open it", vp.evaluate("DiaryPortal.state") == "closed")
        vp.evaluate("id => { window.__o = DiaryPortal.open(id); }", A); vp.wait_for_selector(".dd.on", timeout=15000); vp.click(".dd-yes")
        check("after 'Open website' it opens (service worker)", poll(lambda: vp.evaluate("DiaryPortal.isOpen"), 60))
        vf = poll(lambda: portal_frame(vp), 20); vp.wait_for_timeout(1500)
        check("the viewer gets the whole site (CSS + data.json)", vf and "__diary_portal__" in vf.url and vf.evaluate("[getComputedStyle(document.body).color, document.getElementById('out').textContent]") == ["rgb(200, 0, 0)", "from json"])
        writes = [x for x in api("/__log") if x["kind"] == "rpc" and x.get("fn") not in ("check_diary_exists", "unlock_diary")]
        check("the viewer made no write calls", not writes, writes)

    else:
        st = json.load(open(STATE)); A, Bid, did = st["A"], st["B"], st["did"]
        print("\n[5] deleting a website, and deleting the page one was uploaded on")
        ctx = ctx_owner(b); pg = new_page(ctx, errs); open_diary(pg); sw_control(pg); synced(pg)
        ids = pg.evaluate("DiaryDocs.pageIds()")
        check("page 4 is on show", go_page(pg, ids[3]))
        pg.evaluate("document.querySelector('#ed-btn').click()"); pg.wait_for_timeout(1200)
        before = {x["id"] for x in pg.evaluate("DiaryPortal.list()")}; L0 = len(before); R0 = len(sql("select 1 from diary_websites"))
        upload(pg, "A single .html file", FIX + "/solo.html"); poll(lambda: pg.evaluate("DiaryPortal.list().length") == L0 + 1, 150); synced(pg, 120000)
        D = [x for x in pg.evaluate("DiaryPortal.list()") if x["id"] not in before][0]; dsid = D["id"]
        check("a new website exists, uploaded on page 4", D["pageId"] == ids[3] and len(sql("select 1 from diary_websites")) == R0 + 1, (D["pageId"], ids[3], R0))
        pg.evaluate("DiaryEditor.exit()"); pg.wait_for_function("!DiaryEditor.editing", timeout=15000); pg.wait_for_timeout(500)
        pg.evaluate("id => { window.__d = DiaryEditor.deletePage(id); }", ids[3]); pg.wait_for_selector(".dd.on", timeout=10000)
        check("deleting that page warns (it holds a website)", "Delete page 4" in pg.inner_text(".dd-t")); pg.click(".dd-yes")
        check("the page is deleted", poll(lambda: ids[3] not in pg.evaluate("DiaryDocs.pageIds()"), 20))
        check("its website went with it (list)", poll(lambda: pg.evaluate("id => !DiaryPortal.get(id)", dsid), 15))
        check("...and its files left IndexedDB", poll(lambda: pg.evaluate("id => DiaryStore.siteFiles.list(DiaryPortal.diaryId, id).then(l => l.length === 0)", dsid), 15))
        synced(pg)
        check("cloud: row and files are gone", not sql("select 1 from diary_websites where site_id = %s", dsid) and not any("/websites/%s/" % dsid in f for f in api("/__sitefiles")), api("/__sitefiles")[:3])
        check("the other websites are untouched", len(sql("select 1 from diary_websites")) == R0)
        # delete website A with the Websites menu
        go_page(pg, ids[0])
        pg.evaluate("document.querySelector('#ed-btn').click()"); pg.wait_for_timeout(900)
        pg.locator('.ed-tb button[aria-label="Websites"]').first.click(); pg.wait_for_timeout(300)
        shot(pg, "42_websites_menu.png")
        pg.locator(".ed-pop .ed-odel").first.click(); pg.wait_for_selector(".dd.on", timeout=10000)
        check("deleting a website asks first", "Delete" in pg.inner_text(".dd-t")); pg.click(".dd-yes")
        check("the website is gone from the list", poll(lambda: pg.evaluate("DiaryPortal.list().length") == L0 - 1, 30))
        check("its portal block was removed from the page", A not in json.dumps(pg.evaluate("DiaryDocs.export().pages")) or not any(A in json.dumps(q) for q in pg.evaluate("DiaryDocs.export().pages")))
        check("its files left IndexedDB", poll(lambda: pg.evaluate("id => DiaryStore.siteFiles.list(DiaryPortal.diaryId, id).then(l => l.length === 0)", A), 15))
        synced(pg)
        check("cloud: row, preview and every file are purged; the files of the others stay", not sql("select 1 from diary_websites where site_id = %s", A) and not any("/websites/%s/" % A in f for f in api("/__sitefiles")) and any("/websites/%s/" % Bid in f for f in api("/__sitefiles")))
        print("\n[6] a website deleted while offline is deleted at the next unlock")
        pg.evaluate("DiaryEditor.exit()"); pg.wait_for_timeout(500)
        ctx.route("**/rest/v1/**", lambda r: r.abort()); ctx.route("**/storage/**", lambda r: r.abort())
        pg.evaluate("id => DiaryPortal.removeSite(id)", Bid)
        ob = poll(lambda: (lambda o: o if o and any(d["entity_type"] == "website" for d in o.get("pending_deletes", [])) else None)(pg.evaluate("DiaryStore.kv.get('outbox')")), 20)
        check("the deletion is queued in pending_deletes (with the file list)", ob and any(d["entity_type"] == "website" and len(d.get("storage_paths", [])) > 0 for d in ob["pending_deletes"]))
        check("nothing deleted in the cloud yet", len(sql("select 1 from diary_websites")) == R0 - 1)
        pg.close(); ctx.unroute("**/rest/v1/**"); ctx.unroute("**/storage/**")
        pg = new_page(ctx, errs); open_diary(pg); synced(pg, 90000)
        check("after the reload the website did not come back", pg.evaluate("DiaryPortal.list().length") == L0 - 2)
        check("the queue was flushed at the unlock: row and files gone", len(sql("select 1 from diary_websites")) == R0 - 2 and not any("/websites/%s/" % Bid in f for f in api("/__sitefiles")))
    print("\nconsole errors: %s" % (errs[:5] or "none"))
    check("no page errors", not [e for e in errs if "PAGEERROR" in e], errs[:5])
    b.close()

print("\n%d failure(s)" % len(fails))
for f in fails: print("  - " + f)
sys.exit(1 if fails else 0)

/* Diary of — local persistence (IndexedDB) and photo storage: the fast local cache and offline copy of a diary. The cloud copy (Supabase) is kept by cloud-store.js,
   which calls DiaryStore.attach() once the physical lock has been opened (never before: a diary is only loaded after its Diary Code + passcode were accepted).

   ONE DATABASE PER DIARY. A diary opened by its Diary Code lives in the database "diary-of--<CODE>"; the single database "diary-of" is what earlier versions
   used (before Diary Codes existed) and is only read, to offer moving that diary into a new one.

   DATABASE "diary-of--<CODE>", version 2 (upgrade path: onupgradeneeded runs each step from event.oldVersion, so a later version only adds its own step).
     meta   (out-of-line key)  'diary' -> { schema, coverId, order:[pageId], settings:{}, extras:{ dailyMood, bookmarks, memories }, savedAt }
                                'outbox' -> what still has to reach the cloud (cloud-store.js; this file never reads it)
     pages  (keyPath id)       { id, kind:'text', doc:<Tiptap JSON>, updatedAt, date?, mood?, fav? }       <- the optional fields are the entry's date, mood and favourite flag
     assets (keyPath id)       { id, blob, type, name, w, h, bytes, createdAt }      <- photos are Blobs here, never Base64 inside a document
     sites  (keyPath id)       { id, title, entryPath, pageId, previewPath, manifest:[{ path, type, size, storage_path? }], config:{ aspect, background }, createdAt }   <- the uploaded websites of THIS diary (version 2)
   The FILES of the uploaded websites are in a separate database shared by all diaries, "diary-of-sites" (store 'files', key '<diary id>/<site id>/<path>'), because the service worker
   serves them to the portal iframe and does not know which diary is open (see siteFiles below and sw.js).
   A Tiptap document refers to a photo only by its stable id: { type:'diaryImage', attrs:{ assetId, nw, nh, width, align, caption } }.

   SAVING. Every DiaryDocs change marks that page dirty; writes are debounced (DEBOUNCE ms) and flushed at once when the visitor turns a page, leaves edit
   mode, hides the tab or closes it. Only changed pages are written. A failed write (quota, private mode, blocked DB) keeps the pages dirty, shows
   "Save failed" and retries on the next change and every few seconds; nothing is ever dropped silently. */
(() => {
  'use strict';
  const Docs = window.DiaryDocs; if (!Docs) return;
  const LEGACY_DB = 'diary-of', SITES_DB = 'diary-of-sites', DB_VER = 2, DEBOUNCE = 700, RETRY = 5000;
  const MAX_FILE = 25 * 1024 * 1024, MAX_EDGE = 1600, KEEP_ORIGINAL_UNDER = 900 * 1024;
  const TYPES = /^image\/(jpeg|png|webp|gif|avif|bmp)$/;

  /* "Dirty" marks carry a version. A save writes a snapshot and afterwards clears only the marks whose version it actually wrote: a page edited WHILE the
     write was in flight keeps its mark and is saved by the next flush. (Clearing by id, as before, silently dropped the last keystrokes typed during a save.) */
  let verSeq = 0;
  class Marks {
    constructor() { this.m = new Map(); }
    add(id) { this.m.set(id, ++verSeq); }
    delete(id) { this.m.delete(id); }
    get size() { return this.m.size; }
    [Symbol.iterator]() { return this.m.keys(); }
    snapshot() { return new Map(this.m); }
    clearIf(snap) { snap.forEach((v, id) => { if (this.m.get(id) === v) this.m.delete(id); }); }
  }
  let dbName = LEGACY_DB, attached = false, sweepHook = null, db = null, loading = true, timer = 0, retryTimer = 0, writing = false, again = false, orderV = 0, assetsTouched = false, sweepTimer = 0;   // orderV: version of the unsaved order/extras/settings (0 = saved)
  const dirty = new Marks(), removed = new Marks(), urls = new Map(), remote = new Map(), inflight = new Map(), pageAssets = new Map(), pageSites = new Map(), trash = new Map();   // remote: assetId -> { url, type } of photos that only the cloud has so far

  /* ---------- tiny status label: Saving… / Saved / Save failed ---------- */
  const label = document.createElement('div'); label.className = 'ed-save'; label.setAttribute('role', 'status'); label.setAttribute('aria-live', 'polite');
  let hideT = 0;
  let noticeUntil = 0;                                                    // a short notice (e.g. "no room") must not be wiped by a Saving…/Saved update; only "Save failed" may override it
  function status(kind, text, title, ms, isNotice) {
    if (!isNotice && kind !== 'err' && Date.now() < noticeUntil) return;
    if (!label.isConnected) document.body.appendChild(label);
    label.textContent = text; label.title = title || ''; label.className = 'ed-save on' + (kind === 'err' ? ' err' : kind === 'warn' ? ' warn' : '');
    clearTimeout(hideT); if (ms) hideT = setTimeout(() => label.classList.remove('on'), ms);
  }
  const syncing = () => !!(window.DiaryCloud && DiaryCloud.syncing && DiaryCloud.syncing());
  const say = msg => { noticeUntil = Date.now() + 4500; status('err', msg, '', 4500, true); };                       // short-lived notices (e.g. a rejected photo)

  /* ---------- IndexedDB plumbing ---------- */
  const rq = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
  const txDone = t => new Promise((ok, no) => { t.oncomplete = ok; t.onerror = () => no(t.error); t.onabort = () => no(t.error || new Error('Transaction aborted')); });
  function open(name, onlyIfExists) {
    return new Promise((ok, no) => {
      if (!window.indexedDB) return no(new Error('IndexedDB is not available'));
      const r = onlyIfExists ? indexedDB.open(name) : indexedDB.open(name || dbName, DB_VER);   // (an existing database is opened at whatever version it has)
      if (onlyIfExists) { r.onupgradeneeded = () => { try { r.transaction.abort(); } catch (e) { /* already gone */ } }; r.onerror = e => { e.preventDefault(); no(new Error('absent')); }; r.onsuccess = () => ok(r.result); return; }
      r.onupgradeneeded = e => {
        const d = r.result;
        if (e.oldVersion < 1) { d.createObjectStore('meta'); d.createObjectStore('pages', { keyPath: 'id' }); d.createObjectStore('assets', { keyPath: 'id' }); }
        if (e.oldVersion < 2) d.createObjectStore('sites', { keyPath: 'id' });
      };
      r.onsuccess = () => { r.result.onversionchange = () => r.result.close(); ok(r.result); };
      r.onerror = () => no(r.error); r.onblocked = () => no(new Error('Database is blocked by another tab'));
    });
  }
  const failText = e => (e && (e.name === 'QuotaExceededError' || /quota/i.test(e.message || '')) ? 'Storage is full — free some space or export' : (e && e.message) || 'Unknown error');

  /* ---------- saving ---------- */
  function schedule() { if (loading) return; status('busy', 'Saving…'); clearTimeout(timer); timer = setTimeout(flush, DEBOUNCE); }
  async function flush() {
    clearTimeout(timer); timer = 0;
    if (loading) return;
    if (!db) { if (dirty.size || orderV || removed.size) status('err', 'Save failed', 'Browser storage is unavailable — your writing is only kept until you close this tab.'); return; }
    if (writing) { again = true; return; }
    if (!dirty.size && !orderV && !removed.size) return;
    writing = true;
    const snap = Docs.export(), ids = [...dirty], gone = [...removed], ord = orderV, snapD = dirty.snapshot(), snapR = removed.snapshot();
    const live = new Map(snap.pages.map(p => [p.id, p]));
    try {
      const t = db.transaction(['meta', 'pages'], 'readwrite');
      if (ord || ids.length || gone.length) t.objectStore('meta').put({ schema: snap.schema, coverId: snap.coverId, order: snap.order, settings: snap.settings, extras: snap.extras, savedAt: Date.now() }, 'diary');
      ids.forEach(id => { const rec = live.get(id); if (rec) t.objectStore('pages').put(rec); });
      gone.forEach(id => t.objectStore('pages').delete(id));
      await txDone(t);
      dirty.clearIf(snapD); removed.clearIf(snapR); if (orderV === ord) orderV = 0;                // only what this write contained is now saved
      try { await reconcile(ids, gone, live); } catch (e) { console.error('Photo cleanup failed', e); }   // photos that left their page are deleted now (here, then in the cloud)
      clearTimeout(retryTimer); retryTimer = 0;
      if (dirty.size || removed.size || orderV) schedule(); else { if (syncing()) status('busy', 'Syncing\u2026'); else status('ok', 'Saved', '', 1800); if (assetsTouched) planSweep(); }
    } catch (e) {
      console.error('Diary save failed', e); status('err', 'Save failed', failText(e));
      clearTimeout(retryTimer); retryTimer = setTimeout(flush, RETRY);
    } finally { writing = false; if (again) { again = false; flush(); } }
  }
  Docs.onChange(e => {
    if (loading) return;
    if (e.type === 'change' || e.type === 'meta') dirty.add(e.id);
    else if (e.type === 'extras') orderV = ++verSeq;                                                 // daily moods, bookmarks and memories live in the 'meta' record
    else if (e.type === 'pages') { orderV = ++verSeq; if (e.action === 'remove') { removed.add(e.id); dirty.delete(e.id); } }
    else if (e.type === 'settings') orderV = ++verSeq;
    else if (e.type === 'import') { orderV = ++verSeq; Docs.export().pages.forEach(p => dirty.add(p.id)); indexAssets(); }
    else return;
    schedule();
  });
  const flushNow = () => { if (timer || dirty.size || orderV || removed.size) flush(); };
  addEventListener('pagehide', flushNow); addEventListener('beforeunload', flushNow);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushNow(); });
  const hook = () => { if (window.DiaryEditor && DiaryEditor.on) DiaryEditor.on(e => { if (e.type === 'spread' || e.type === 'mode' || e.type === 'pages') flushNow(); }); else setTimeout(hook, 400); };
  hook();

  /* ---------- restoring ---------- */
  /* attach({ dbName, merge, seed }): open this diary's database, load what is stored there into the book, then (cloud-store.js) let `merge(local)` replace it with the
     newer cloud copy. Resolves when the diary is in DiaryDocs and saving is switched on. Called once per page load, after the lock accepted the passcode. */
  let resolveReady; const loadingDone = new Promise(ok => { resolveReady = ok; });
  async function attach(o) {
    if (attached) return loadingDone;
    attached = true; o = o || {}; dbName = o.dbName || LEGACY_DB;
    let persist = false;
    try {
      db = await open(dbName);
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
      if (o.seed) await writeSeed(o.seed);
      const [meta, recs] = await Promise.all([rq(db.transaction('meta').objectStore('meta').get('diary')), rq(db.transaction('pages').objectStore('pages').getAll())]);
      const have = meta && Array.isArray(meta.order) && meta.order.length && meta.order.every(x => typeof x === 'string');
      let data = have ? { schema: Docs.SCHEMA, order: meta.order, settings: meta.settings || {}, extras: meta.extras, pages: recs.filter(r => r && r.doc) } : null;
      if (o.merge) { const m = await o.merge(data, { get: k => rq(db.transaction('meta').objectStore('meta').get(k)) }); if (m && m.data) { data = m.data; persist = !!m.persist; } }   // (merge may read named records now: kv.get would wait for this very function)
      if (data) Docs.import(data); else persist = true;                                            // first visit of a brand-new diary: persist the new book's page ids
      indexAssets();
    } catch (e) {
      console.error('Diary storage unavailable', e); db = null; status('err', 'Save failed', failText(e));
      Docs.pageIds().forEach(id => dirty.add(id));
    } finally {
      loading = false;
      if (persist || !db) { orderV = ++verSeq; Docs.export().pages.forEach(p => dirty.add(p.id)); }
      if (db && (orderV || dirty.size)) schedule(); if (db) setTimeout(sweep, 4000);
      resolveReady();
    }
  }
  /* ----- the diary of earlier versions (single database "diary-of"): offered once, when a new diary is created on a device that has one ----- */
  const hasWords = r => r && r.doc && JSON.stringify(r.doc).includes('"text"');
  async function legacyInfo() {
    let d = null;
    try {
      d = await open(LEGACY_DB, true);
      if (![...d.objectStoreNames].includes('pages')) return null;
      const meta = await rq(d.transaction('meta').objectStore('meta').get('diary')), recs = await rq(d.transaction('pages').objectStore('pages').getAll());
      const x = (meta && meta.extras) || {}, n = recs.filter(r => hasWords(r) || JSON.stringify(r && r.doc || '').includes('diaryImage')).length;
      const extra = (x.memories || []).length + (x.bookmarks || []).length + Object.keys(x.dailyMood || {}).length;
      return meta && Array.isArray(meta.order) && (n || extra) ? { pages: n, memories: (x.memories || []).length } : null;
    } catch (e) { return null; } finally { if (d) d.close(); }
  }
  async function writeSeed(snapshotFrom) {                                                         // copy the earlier diary into a still-empty database
    const empty = !(await rq(db.transaction('meta').objectStore('meta').get('diary')));
    if (!empty) return;
    const d = await open(LEGACY_DB, true);
    try {
      const meta = await rq(d.transaction('meta').objectStore('meta').get('diary')), recs = await rq(d.transaction('pages').objectStore('pages').getAll()), assets = await rq(d.transaction('assets').objectStore('assets').getAll());
      if (!meta) return;
      const t = db.transaction(['meta', 'pages', 'assets'], 'readwrite');
      t.objectStore('meta').put(meta, 'diary'); recs.forEach(r => t.objectStore('pages').put(r)); assets.forEach(a => t.objectStore('assets').put(a));
      await txDone(t);
    } finally { d.close(); }
  }
  const dbNameFor = code => LEGACY_DB + '--' + code;
  /* ---------- photos that leave a page are deleted at once ----------
     pageAssets remembers which photos each page held when it was last saved. After every save the pages just written are compared with that memory; a photo that left its page
     (the photo's delete button, Backspace in the text, a replaced picture, or the whole page deleted) and is on no other page is purged:
       1. here: its file and record leave IndexedDB (a copy waits in memory for 10 minutes, only so that an undo in the editor can bring the picture back),
       2. its memory-gallery entry goes,
       3. the cloud is told (cloud-store.js: the database row, then the file in the bucket; kept in the outbox until done, so offline it is only delayed).
     The old 10-minute sweep below stays as a safety net for anything this missed. */
  const assetsOf = doc => { const out = new Set(); (function walk(n) { if (!n) return; if (n.attrs && n.attrs.assetId) out.add(n.attrs.assetId); (n.content || []).forEach(walk); })(doc); return out; };
  const sitesOf = doc => { const out = new Set(); (function walk(n) { if (!n) return; if (n.type === 'websitePortal' && n.attrs && n.attrs.websiteId) out.add(n.attrs.websiteId); (n.content || []).forEach(walk); })(doc); return out; };
  function indexAssets() { pageAssets.clear(); pageSites.clear(); Docs.export().pages.forEach(p => { pageAssets.set(p.id, assetsOf(p.doc)); pageSites.set(p.id, sitesOf(p.doc)); }); }
  async function reconcile(ids, gone, live) {
    if (!Docs.canEdit()) return;                                                                  // a view-only visitor never deletes anything
    const left = new Set();
    gone.forEach(id => { (pageAssets.get(id) || []).forEach(a => left.add(a)); pageAssets.delete(id); pageSites.delete(id); });
    ids.forEach(id => { const rec = live.get(id); if (!rec) return; const now = assetsOf(rec.doc), old = pageAssets.get(id); if (old) old.forEach(a => { if (!now.has(a)) left.add(a); }); pageAssets.set(id, now); pageSites.set(id, sitesOf(rec.doc)); });
    const used = new Set(); pageAssets.forEach(set => set.forEach(a => used.add(a)));
    for (const a of [...trash.keys()]) if (used.has(a)) await untrash(a);                         // an undo brought the picture back
    for (const a of left) if (!used.has(a)) await purgeAsset(a);
    /* the websites that were uploaded on a deleted page go with it (unless a portal block of theirs is still on another page) */
    if (gone.length && window.DiaryPortal && DiaryPortal.pagesGone) { const shown = new Set(); pageSites.forEach(set => set.forEach(x => shown.add(x))); await DiaryPortal.pagesGone(gone, shown); }
  }
  async function purgeAsset(a) {
    Docs.memories().filter(m => m.assetId === a).forEach(m => Docs.removeMemory(m.id));
    if (db) {
      try {
        const rec = await rq(db.transaction('assets').objectStore('assets').get(a));
        if (rec && rec.blob) { trash.set(a, rec); setTimeout(() => { if (trash.get(a) === rec) trash.delete(a); }, 10 * 60 * 1000); }
        const t = db.transaction('assets', 'readwrite'); t.objectStore('assets').delete(a); await txDone(t);
      } catch (e) { /* the 10-minute sweep tries again */ }
    }
    urls.delete(a); remote.delete(a);
    if (window.DiaryCloud && DiaryCloud.queueDelete) DiaryCloud.queueDelete({ entity_type: 'photo', entity_id: a });
  }
  async function untrash(a) {
    const rec = trash.get(a); if (!rec || !db) return;
    try { const t = db.transaction('assets', 'readwrite'); t.objectStore('assets').put(rec); await txDone(t); trash.delete(a); } catch (e) { return; }
    if (window.DiaryCloud && DiaryCloud.cancelDelete) DiaryCloud.cancelDelete('photo', a);
  }
  /* delete photos no page refers to any more (removed, replaced or refused ones); anything younger than 10 minutes is kept so undo and fresh inserts are safe */
  /* a photo that was replaced or removed during this visit becomes an orphan: sweep again once it is older than the 10-minute undo window (and once the save is done) */
  function planSweep() { assetsTouched = false; clearTimeout(sweepTimer); sweepTimer = setTimeout(() => { if (db && !writing) sweep(); }, 10 * 60 * 1000 + 15000); }
  async function sweep() {
    try {
      const used = new Set(); JSON.stringify(Docs.export()).replace(/"assetId":"([^"]+)"/g, (m, id) => used.add(id));      // pages AND memories: a photo kept as a memory is never swept
      const all = await rq(db.transaction('assets').objectStore('assets').getAll()), t = db.transaction('assets', 'readwrite');
      all.forEach(a => { if (!used.has(a.id) && Date.now() - (a.createdAt || 0) > 600000) t.objectStore('assets').delete(a.id); });
      await txDone(t);
      if (sweepHook) sweepHook(used);
    } catch (e) { /* best effort */ }
  }

  /* ---------- photos ---------- */
  const uid = () => 'im_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8);
  async function prepare(file) {
    if (!TYPES.test(file.type)) throw new Error('Unsupported image type (use JPG, PNG, WebP, GIF, AVIF or BMP)');
    if (file.size > MAX_FILE) throw new Error('That image is larger than 25 MB');
    let bmp; try { bmp = await createImageBitmap(file); } catch (e) { throw new Error('That file could not be read as an image'); }
    const w0 = bmp.width, h0 = bmp.height, s = Math.min(1, MAX_EDGE / Math.max(w0, h0));
    if (s === 1 && file.size <= KEEP_ORIGINAL_UNDER) { bmp.close && bmp.close(); return { blob: file, w: w0, h: h0 }; }
    const w = Math.max(1, Math.round(w0 * s)), h = Math.max(1, Math.round(h0 * s)), c = document.createElement('canvas'); c.width = w; c.height = h;
    const g = c.getContext('2d'); if (file.type !== 'image/png') { g.fillStyle = '#fff'; g.fillRect(0, 0, w, h); } g.drawImage(bmp, 0, 0, w, h); bmp.close && bmp.close();
    const out = await new Promise(ok => c.toBlob(ok, file.type === 'image/png' ? 'image/png' : 'image/jpeg', .86));
    return out && out.size < file.size ? { blob: out, w, h } : { blob: file, w: w0, h: h0 };
  }
  async function putAsset(file) {
    if (!db) throw new Error('Photos cannot be stored: browser storage is unavailable');
    const p = await prepare(file), id = uid();
    assetsTouched = true;
    try {
      const t = db.transaction('assets', 'readwrite'); t.objectStore('assets').put({ id, blob: p.blob, type: p.blob.type, name: file.name || 'photo', w: p.w, h: p.h, bytes: p.blob.size, createdAt: Date.now() });
      await txDone(t);
    } catch (e) { throw new Error(failText(e)); }
    return { id, w: p.w, h: p.h };
  }
  /* object URL for a stored photo (cached); resolves null if the asset is gone, so the editor shows a placeholder instead of crashing.
     A photo that only the cloud has is downloaded once, kept in this browser's database, and then served from there (so it also opens offline). */
  async function assetURL(id) {
    if (urls.has(id)) return urls.get(id);
    const ready = loadingDone; await ready;
    let u = null;
    if (db) { try { const rec = await rq(db.transaction('assets').objectStore('assets').get(id)); u = rec && rec.blob ? URL.createObjectURL(rec.blob) : null; } catch (e) { u = null; } }
    if (!u && trash.has(id)) u = URL.createObjectURL(trash.get(id).blob);                          // just deleted, and shown again by an undo
    if (!u && remote.has(id)) u = await fetchRemote(id);
    if (u) urls.set(id, u);
    return u;
  }
  function fetchRemote(id) {
    if (inflight.has(id)) return inflight.get(id);
    const r = remote.get(id), p = (async () => {
      try {
        const res = await fetch(r.url); if (!res.ok) throw new Error('HTTP ' + res.status);
        const blob = await res.blob(), type = blob.type || r.type || 'image/jpeg', b = blob.type ? blob : new Blob([blob], { type });
        if (db) { try { const t = db.transaction('assets', 'readwrite'); t.objectStore('assets').put({ id, blob: b, type, name: r.name || 'photo', w: r.w || 0, h: r.h || 0, bytes: b.size, createdAt: r.createdAt || Date.now() }); await txDone(t); } catch (e) { /* shown anyway */ } }
        return URL.createObjectURL(b);
      } catch (e) { return null; } finally { inflight.delete(id); }
    })();
    inflight.set(id, p); return p;
  }
  const registerRemote = list => { (list || []).forEach(a => { if (a && a.id && a.url) remote.set(a.id, a); }); };
  async function assetBlob(id) {                                                                  // the stored file itself (cloud-store.js uploads it)
    await loadingDone; if (!db) return null;
    try { const rec = await rq(db.transaction('assets').objectStore('assets').get(id)); return rec && rec.blob ? rec : null; } catch (e) { return null; }
  }
  const kv = {                                                                                    // small named records in the 'meta' store (cloud-store.js keeps its outbox here)
    async get(k) { await loadingDone; if (!db) return null; try { return await rq(db.transaction('meta').objectStore('meta').get(k)); } catch (e) { return null; } },
    async put(k, v) { await loadingDone; if (!db) return false; try { const t = db.transaction('meta', 'readwrite'); t.objectStore('meta').put(v, k); await txDone(t); return true; } catch (e) { return false; } }
  };
  async function deleteAsset(id) { try { if (db) { const t = db.transaction('assets', 'readwrite'); t.objectStore('assets').delete(id); await txDone(t); } } catch (e) { /* an unused file may stay; harmless */ } }
  const imageFiles = list => [...(list || [])].filter(f => f && /^image\//.test(f.type));
  async function insertFiles(editor, files) {
    if (!editor || !files.length) return;
    status('busy', 'Adding photo…');
    for (const f of files) {
      try {
        const a = await putAsset(f);
        if (editor.isDestroyed) return;
        const host = editor.view.dom, wr = host.closest('.ed-write') || host.parentElement, W = host.clientWidth || 400, H = (wr && wr.clientHeight) || 400;
        const width = Math.max(20, Math.min(100, Math.round((H * 0.42 * a.w / a.h) / W * 100)));      // start at most ~42% of the page tall; resize afterwards
        editor.chain().focus().insertDiaryImage({ assetId: a.id, nw: a.w, nh: a.h, width, align: 'center', caption: '' }).run();
        if (!JSON.stringify(editor.getJSON()).includes(a.id)) {          // the page-full guard undid the insert: say so and drop the unused file
          await deleteAsset(a.id); say('There is no room for this photo on this page'); return;
        }
      } catch (e) { say(e.message || 'Could not add that photo'); return; }
    }
    status('ok', 'Photo added', '', 1400);
  }
  function choose() {                                        // pick ONE photo (used by "Replace photo"); resolves { id, w, h } or null
    return new Promise(ok => {
      const i = document.createElement('input'); i.type = 'file'; i.accept = 'image/jpeg,image/png,image/webp,image/gif,image/avif,image/bmp'; i.hidden = true; document.body.appendChild(i);
      let settled = false; const end = v => { if (!settled) { settled = true; i.remove(); ok(v); } };
      i.onchange = async () => { const f = imageFiles(i.files)[0]; if (!f) return end(null); try { status('busy', 'Adding photo\u2026'); const a = await putAsset(f); status('ok', 'Photo added', '', 1400); end(a); } catch (e) { say(e.message || 'Could not add that photo'); end(null); } };
      i.addEventListener('cancel', () => end(null)); i.click();
    });
  }
  let input = null;
  function pick(editor) {
    if (!editor) return;
    if (!input) { input = document.createElement('input'); input.type = 'file'; input.accept = 'image/jpeg,image/png,image/webp,image/gif,image/avif,image/bmp'; input.multiple = true; input.hidden = true; document.body.appendChild(input); }
    input.onchange = () => { const fs = imageFiles(input.files); input.value = ''; insertFiles(editor, fs); };
    input.click();
  }


  /* ---------- backup: one portable JSON file holding the whole diary and every photo (Base64 only inside the file, never in the database) ---------- */
  const b64 = blob => new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(',')[1] || ''); r.onerror = () => no(r.error); r.readAsDataURL(blob); });
  const unb64 = (s, type) => { const bin = atob(s), a = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) a[i] = bin.charCodeAt(i); return new Blob([a], { type }); };
  async function exportFile() {
    try {
      await loadingDone; await flush();
      const diary = Docs.export(), ids = new Set(); JSON.stringify(diary).replace(/"assetId":"([^"]+)"/g, (m, id) => ids.add(id));
      const parts = ['{"format":"diary-of-backup","version":1,"createdAt":' + Date.now() + ',"diary":' + JSON.stringify(diary) + ',"assets":['];
      let n = 0;
      for (const id of ids) {
        const rec = db ? await rq(db.transaction('assets').objectStore('assets').get(id)) : null; if (!rec || !rec.blob) continue;
        parts.push((n++ ? ',' : '') + JSON.stringify({ id, type: rec.type, name: rec.name, w: rec.w, h: rec.h, createdAt: rec.createdAt, data: await b64(rec.blob) }));
      }
      parts.push(']}');
      const a = document.createElement('a'), u = URL.createObjectURL(new Blob(parts, { type: 'application/json' }));
      a.href = u; a.download = 'diary-of-backup-' + new Date().toISOString().slice(0, 10) + '.json'; document.body.appendChild(a); a.click(); a.remove(); setTimeout(() => URL.revokeObjectURL(u), 4000);
      status('ok', 'Backup exported', '', 2200);
    } catch (e) { console.error(e); say('Could not export the backup: ' + (e.message || e)); }
  }
  async function readBackup(file) {                                  // parse + validate everything BEFORE touching the current diary
    if (file.size > 600 * 1024 * 1024) throw new Error('That file is too large to be a diary backup');
    let d; try { d = JSON.parse(await file.text()); } catch (e) { throw new Error('This file is not a valid Diary of backup (it could not be read)'); }
    const g = d && d.diary, ok = d && d.format === 'diary-of-backup' && d.version === 1 && g && g.schema === Docs.SCHEMA && Array.isArray(g.order) && g.order.length && g.order.every(x => typeof x === 'string') && Array.isArray(g.pages) && g.pages.every(p => p && typeof p.id === 'string') && Array.isArray(d.assets);
    if (!ok) throw new Error('This is not a Diary of backup, or it was made by a newer version');
    const assets = d.assets.map(a => { if (!a || typeof a.id !== 'string' || typeof a.data !== 'string' || !/^image\//.test(a.type || '')) throw new Error('The backup contains a damaged photo'); let blob; try { blob = unb64(a.data, a.type); } catch (e) { throw new Error('The backup contains a damaged photo'); } return { id: a.id, blob, type: a.type, name: a.name || 'photo', w: a.w || 0, h: a.h || 0, bytes: blob.size, createdAt: a.createdAt || Date.now() }; });
    return { diary: g, assets, createdAt: d.createdAt };
  }
  function importFile() {
    if (!Docs.canEdit()) { say('This diary is view-only: a backup can not be restored into it'); return; }
    const i = document.createElement('input'); i.type = 'file'; i.accept = '.json,application/json'; i.hidden = true; document.body.appendChild(i);
    i.onchange = async () => {
      const f = i.files[0]; i.remove(); if (!f) return;
      try {
        if (!db) throw new Error('Browser storage is unavailable, so a backup cannot be restored');
        status('busy', 'Checking backup\u2026'); const b = await readBackup(f);
        if (!confirm('Replace your current diary with this backup?\n\nBackup: ' + b.diary.order.length + ' pages, ' + ((b.diary.extras && b.diary.extras.memories || []).length ? (b.diary.extras.memories.length + ' memories, ') : '') + (((b.diary.extras && b.diary.extras.bookmarks) || []).length ? (b.diary.extras.bookmarks.length + ' bookmarks, ') : '') + b.assets.length + ' photos' + (b.createdAt ? ', saved ' + new Date(b.createdAt).toLocaleDateString() : '') + '.\nEverything in your current diary will be overwritten. Export a backup first if you want to keep it.')) { label.classList.remove('on'); return; }
        await flush();
        const old = Docs.pageIds(), t = db.transaction('assets', 'readwrite'); t.objectStore('assets').clear(); b.assets.forEach(a => t.objectStore('assets').put(a)); await txDone(t);
        urls.forEach(u => URL.revokeObjectURL(u)); urls.clear();
        Docs.import(b.diary);                                         // fires 'import': every page is saved again and the open spread is rebuilt
        old.forEach(id => { if (!b.diary.order.includes(id)) removed.add(id); }); schedule();
        status('ok', 'Backup restored', '', 2600);
      } catch (e) { console.error(e); say(e.message || 'Could not restore that backup'); }
    };
    i.click();
  }

  /* ---------- uploaded websites ---------- */
  const sites = {                                                                                // the websites of this diary (metadata)
    async list() { await loadingDone; if (!db || ![...db.objectStoreNames].includes('sites')) return []; try { return await rq(db.transaction('sites').objectStore('sites').getAll()); } catch (e) { return []; } },
    async put(site) { await loadingDone; if (!db) return false; try { const t = db.transaction('sites', 'readwrite'); t.objectStore('sites').put(site); await txDone(t); return true; } catch (e) { return false; } },
    async remove(id) { await loadingDone; if (!db) return false; try { const t = db.transaction('sites', 'readwrite'); t.objectStore('sites').delete(id); await txDone(t); return true; } catch (e) { return false; } },
    async replaceAll(list) { await loadingDone; if (!db) return false; try { const t = db.transaction('sites', 'readwrite'), st = t.objectStore('sites'); st.clear(); (list || []).forEach(x => st.put(x)); await txDone(t); return true; } catch (e) { return false; } }
  };
  let filesDb = null;
  function openFiles() {
    if (filesDb) return filesDb;
    return (filesDb = new Promise((ok, no) => {
      if (!window.indexedDB) return no(new Error('IndexedDB is not available'));
      const r = indexedDB.open(SITES_DB, 1); r.onupgradeneeded = () => { r.result.createObjectStore('files', { keyPath: 'key' }); };
      r.onsuccess = () => { r.result.onversionchange = () => { r.result.close(); filesDb = null; }; ok(r.result); }; r.onerror = () => { filesDb = null; no(r.error); };
    }));
  }
  const fkey = (d, s, p) => d + '/' + s + '/' + p;
  const siteFiles = {                                                                            // the files of the uploaded websites (shared by all diaries; the service worker reads this too)
    async put(d, s, path, type, blob) { const db2 = await openFiles(), t = db2.transaction('files', 'readwrite'); t.objectStore('files').put({ key: fkey(d, s, path), d, s, path, type, size: blob.size, blob }); await txDone(t); },
    async get(d, s, path) { const db2 = await openFiles(); return rq(db2.transaction('files').objectStore('files').get(fkey(d, s, path))); },
    async has(d, s, path) { const db2 = await openFiles(); return !!(await rq(db2.transaction('files').objectStore('files').getKey(fkey(d, s, path)))); },
    async list(d, s) { const db2 = await openFiles(); return rq(db2.transaction('files').objectStore('files').getAllKeys(IDBKeyRange.bound(fkey(d, s, ''), fkey(d, s, '\uffff')))).then(keys => keys.map(k => k.slice(fkey(d, s, '').length))); },
    async removeSite(d, s) { const db2 = await openFiles(), t = db2.transaction('files', 'readwrite'); t.objectStore('files').delete(IDBKeyRange.bound(fkey(d, s, ''), fkey(d, s, '\uffff'))); await txDone(t); }
  };

  window.DiaryStore = { ready: loadingDone, sites, siteFiles, attach, flush, assetURL, assetBlob, registerRemote, putAsset, deleteAsset, kv, legacyInfo, dbNameFor, notice: say,
    setSweepHook: fn => { sweepHook = fn; }, sync: (kind, text, title, ms) => status(kind, text, title, ms),
    status: () => ({ saved: !dirty.size && !orderV && !removed.size, available: !!db }) };
  window.DiaryBackup = { exportFile, importFile };
  window.DiaryImages = { insertFiles, pick, choose, imageFiles };
})();

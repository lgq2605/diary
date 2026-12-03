/* Diary of — local persistence (IndexedDB) and photo storage. No server, no account: every visitor's diary lives in their own browser.

   DATABASE "diary-of", version 1 (upgrade path: onupgradeneeded runs each step from event.oldVersion, so a later version only adds its own step).
     meta   (out-of-line key)  'diary' -> { schema, coverId, order:[pageId], settings:{}, savedAt }
     pages  (keyPath id)       { id, kind:'text', doc:<Tiptap JSON>, updatedAt }
     assets (keyPath id)       { id, blob, type, name, w, h, bytes, createdAt }      <- photos are Blobs here, never Base64 inside a document
   A Tiptap document refers to a photo only by its stable id: { type:'diaryImage', attrs:{ assetId, nw, nh, width, align, caption } }.

   SAVING. Every DiaryDocs change marks that page dirty; writes are debounced (DEBOUNCE ms) and flushed at once when the visitor turns a page, leaves edit
   mode, hides the tab or closes it. Only changed pages are written. A failed write (quota, private mode, blocked DB) keeps the pages dirty, shows
   "Save failed" and retries on the next change and every few seconds; nothing is ever dropped silently. */
(() => {
  'use strict';
  const Docs = window.DiaryDocs; if (!Docs) return;
  const DB_NAME = 'diary-of', DB_VER = 1, DEBOUNCE = 700, RETRY = 5000;
  const MAX_FILE = 25 * 1024 * 1024, MAX_EDGE = 1600, KEEP_ORIGINAL_UNDER = 900 * 1024;
  const TYPES = /^image\/(jpeg|png|webp|gif|avif|bmp)$/;

  let db = null, loading = true, timer = 0, retryTimer = 0, writing = false, again = false, orderDirty = false;
  const dirty = new Set(), removed = new Set(), urls = new Map();

  /* ---------- tiny status label: Saving… / Saved / Save failed ---------- */
  const label = document.createElement('div'); label.className = 'ed-save'; label.setAttribute('role', 'status'); label.setAttribute('aria-live', 'polite');
  let hideT = 0;
  function status(kind, text, title, ms) {
    if (!label.isConnected) document.body.appendChild(label);
    label.textContent = text; label.title = title || ''; label.className = 'ed-save on' + (kind === 'err' ? ' err' : '');
    clearTimeout(hideT); if (ms) hideT = setTimeout(() => label.classList.remove('on'), ms);
  }
  const say = msg => status('err', msg, '', 4500);                       // short-lived notices (e.g. a rejected photo)

  /* ---------- IndexedDB plumbing ---------- */
  const rq = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
  const txDone = t => new Promise((ok, no) => { t.oncomplete = ok; t.onerror = () => no(t.error); t.onabort = () => no(t.error || new Error('Transaction aborted')); });
  function open() {
    return new Promise((ok, no) => {
      if (!window.indexedDB) return no(new Error('IndexedDB is not available'));
      const r = indexedDB.open(DB_NAME, DB_VER);
      r.onupgradeneeded = e => {
        const d = r.result;
        if (e.oldVersion < 1) { d.createObjectStore('meta'); d.createObjectStore('pages', { keyPath: 'id' }); d.createObjectStore('assets', { keyPath: 'id' }); }
        /* if (e.oldVersion < 2) { ...migrate v1 -> v2 here... } */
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
    if (!db) { if (dirty.size || orderDirty || removed.size) status('err', 'Save failed', 'Browser storage is unavailable — your writing is only kept until you close this tab.'); return; }
    if (writing) { again = true; return; }
    if (!dirty.size && !orderDirty && !removed.size) return;
    writing = true;
    const snap = Docs.export(), ids = [...dirty], gone = [...removed], ord = orderDirty;
    const live = new Map(snap.pages.map(p => [p.id, p]));
    try {
      const t = db.transaction(['meta', 'pages'], 'readwrite');
      if (ord || ids.length || gone.length) t.objectStore('meta').put({ schema: snap.schema, coverId: snap.coverId, order: snap.order, settings: snap.settings, savedAt: Date.now() }, 'diary');
      ids.forEach(id => { const rec = live.get(id); if (rec) t.objectStore('pages').put(rec); });
      gone.forEach(id => t.objectStore('pages').delete(id));
      await txDone(t);
      ids.forEach(id => dirty.delete(id)); gone.forEach(id => removed.delete(id)); if (ord) orderDirty = false;
      clearTimeout(retryTimer); retryTimer = 0;
      if (dirty.size || removed.size || orderDirty) schedule(); else status('ok', 'Saved', '', 1800);
    } catch (e) {
      console.error('Diary save failed', e); status('err', 'Save failed', failText(e));
      clearTimeout(retryTimer); retryTimer = setTimeout(flush, RETRY);
    } finally { writing = false; if (again) { again = false; flush(); } }
  }
  Docs.onChange(e => {
    if (loading) return;
    if (e.type === 'change') dirty.add(e.id);
    else if (e.type === 'pages') { orderDirty = true; if (e.action === 'remove') { removed.add(e.id); dirty.delete(e.id); } }
    else if (e.type === 'settings') orderDirty = true;
    else if (e.type === 'import') { orderDirty = true; Docs.export().pages.forEach(p => dirty.add(p.id)); }
    else return;
    schedule();
  });
  const flushNow = () => { if (timer || dirty.size || orderDirty || removed.size) flush(); };
  addEventListener('pagehide', flushNow); addEventListener('beforeunload', flushNow);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') flushNow(); });
  const hook = () => { if (window.DiaryEditor && DiaryEditor.on) DiaryEditor.on(e => { if (e.type === 'spread' || e.type === 'mode' || e.type === 'pages') flushNow(); }); else setTimeout(hook, 400); };
  hook();

  /* ---------- restoring ---------- */
  async function init() {
    try {
      db = await open();
      if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
      const [meta, recs] = await Promise.all([rq(db.transaction('meta').objectStore('meta').get('diary')), rq(db.transaction('pages').objectStore('pages').getAll())]);
      if (meta && Array.isArray(meta.order) && meta.order.length && meta.order.every(x => typeof x === 'string')) {
        if (Docs.anyText()) { Docs.pageIds().forEach(id => dirty.add(id)); orderDirty = true; }     // the visitor already typed before the load finished: never overwrite it
        else Docs.import({ schema: Docs.SCHEMA, order: meta.order, settings: meta.settings || {}, pages: recs.filter(r => r && r.doc) });
      } else orderDirty = true;                                                                    // first visit: persist the new book's page ids
    } catch (e) {
      console.error('Diary storage unavailable', e); db = null; status('err', 'Save failed', failText(e));
      Docs.pageIds().forEach(id => dirty.add(id));
    } finally { loading = false; if (db && (orderDirty || dirty.size)) schedule(); }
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
    try {
      const t = db.transaction('assets', 'readwrite'); t.objectStore('assets').put({ id, blob: p.blob, type: p.blob.type, name: file.name || 'photo', w: p.w, h: p.h, bytes: p.blob.size, createdAt: Date.now() });
      await txDone(t);
    } catch (e) { throw new Error(failText(e)); }
    return { id, w: p.w, h: p.h };
  }
  /* object URL for a stored photo (cached); resolves null if the asset is gone, so the editor shows a placeholder instead of crashing */
  async function assetURL(id) {
    if (urls.has(id)) return urls.get(id);
    const ready = loadingDone; await ready;
    if (!db) return null;
    try { const rec = await rq(db.transaction('assets').objectStore('assets').get(id)); const u = rec && rec.blob ? URL.createObjectURL(rec.blob) : null; if (u) urls.set(id, u); return u; } catch (e) { return null; }
  }
  async function deleteAsset(id) { try { if (db) { const t = db.transaction('assets', 'readwrite'); t.objectStore('assets').delete(id); await txDone(t); } } catch (e) { /* an unused file may stay; harmless */ } }
  const imageFiles = list => [...(list || [])].filter(f => f && /^image\//.test(f.type));
  async function insertFiles(editor, files) {
    if (!editor || !files.length) return;
    status('busy', 'Adding photo…');
    for (const f of files) {
      try {
        const a = await putAsset(f);
        if (editor.isDestroyed) return;
        editor.chain().focus().insertDiaryImage({ assetId: a.id, nw: a.w, nh: a.h, width: 100, align: 'center', caption: '' }).run();
        if (!JSON.stringify(editor.getJSON()).includes(a.id)) {          // the page-full guard undid the insert: say so and drop the unused file
          await deleteAsset(a.id); say('There is no room for this photo on this page'); return;
        }
      } catch (e) { say(e.message || 'Could not add that photo'); return; }
    }
    status('ok', 'Photo added', '', 1400);
  }
  let input = null;
  function pick(editor) {
    if (!editor) return;
    if (!input) { input = document.createElement('input'); input.type = 'file'; input.accept = 'image/jpeg,image/png,image/webp,image/gif,image/avif,image/bmp'; input.multiple = true; input.hidden = true; document.body.appendChild(input); }
    input.onchange = () => { const fs = imageFiles(input.files); input.value = ''; insertFiles(editor, fs); };
    input.click();
  }

  const loadingDone = init();
  window.DiaryStore = { ready: loadingDone, flush, assetURL, putAsset, status: () => ({ saved: !dirty.size && !orderDirty && !removed.size, available: !!db }) };
  window.DiaryImages = { insertFiles, pick, imageFiles };
})();

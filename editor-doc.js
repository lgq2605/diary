/* Diary of — the diary's content and structure (DATA ONLY: no DOM, no Tiptap, no 3D, no navigation state).

   PAGES. Every page has a unique, stable id (generated once, never derived from its position) and its own Tiptap/ProseMirror JSON document:
       PageRecord { id, kind: 'text', doc: { type:'doc', content:[...] }, updatedAt }
   ORDER. The numbered pages of the diary, in reading order, are the id list `order` (page number = index + 1). Inserting or removing a page only changes
   that list, so numbers and positions update by themselves and every page keeps its content. The inside of the front cover is one extra, fixed,
   unnumbered page (COVER_ID) that always sits on the left of the first spread.
   SPREADS. A spread is derived, never stored: slot 0 = cover, slot j = order[j-1]; spread s shows slots 2s (left) and 2s+1 (right).
       p = number of pages  ->  spreads = floor(p/2)+1,  sheets (leaves) = ceil(p/2).
   A missing slot is null: with an even number of pages the last spread has no right-hand page (the book ends on the back cover); with an odd number the
   last sheet has no back yet, so it cannot be turned until another page is added.
   SETTINGS. Display options (page numbers on/off) are kept apart from the content.

   SECTIONS (navigation tabs). After the diary's own pages the same book holds a few fixed chapters (Calendar, Memories, Bookmarks, Mood, Settings), each a
   group of physical pages with ids 'sec:<section>:<n>'. They start on a left page: when the diary has an even number of pages one blank leaf ('sec:pad')
   fills the right-hand side of the diary's last spread. Chapters are derived from the page count, never stored; the diary's own `order`, page ids and
   numbering are untouched, and page numbers / the "of N" count only ever count the diary's pages.
   ENTRIES. An entry is a diary page that holds text or a photo. A page record may also carry optional `date` ('YYYY-MM-DD', set when the page is first
   written to, editable), `mood` (entry mood) and `fav` (favourite). Diary-wide extras live apart from the pages: daily moods, bookmarks and memories.

   READ-ONLY. A view-only visitor (DiaryCloud, cloud-store.js) gets setReadOnly(true): every method below that changes the diary then refuses and returns false / null,
   whatever the interface does. import() (loading a diary into the book) is the only way in, and the storage layer uses it for hydrating.

   Storage lives in diary-store.js (IndexedDB) and cloud-store.js (Supabase); export()/import() are the plain-JSON shape both use. */
(() => {
  'use strict';
  const SCHEMA = 2, COVER_ID = 'cover-inside';
  /* A new diary starts as a blank book of 10 sheets (20 pages): that is what the 3D page block (0.34 thick) physically is, so one sheet is ~0.034 thick and
     turning a page moves one sheet, not a slab. Visitors add more pages from there. */
  const INITIAL_PAGES = 20;

  const SECTIONS = [{ id: 'calendar', label: 'Calendar', pages: 4 }, { id: 'memories', label: 'Memories', pages: 2 }, { id: 'bookmarks', label: 'Bookmarks', pages: 2 },
                    { id: 'mood', label: 'Mood', pages: 2 }, { id: 'settings', label: 'Settings', pages: 4 }];
  const PAD_ID = 'sec:pad', SECTION_PAGES = SECTIONS.reduce((a, x) => a + x.pages, 0);
  const MOOD_IDS = ['happy', 'loved', 'calm', 'sad', 'lonely', 'frustrated', 'anxious', 'excited', 'mixed'];
  const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

  const pages = new Map();            // id -> record (created on first write; a page with no record is simply empty)
  const order = [];                   // numbered pages, in reading order
  const settings = { pageNumbers: true };
  const newExtras = () => ({ dailyMood: {}, bookmarks: [], memories: [] });
  let extras = newExtras();
  const listeners = new Set();
  let seq = 0, readOnly = false;

  const emptyDoc = () => ({ type: 'doc', content: [{ type: 'paragraph' }] });
  const clone = o => JSON.parse(JSON.stringify(o));
  const emit = e => listeners.forEach(fn => { try { fn(e); } catch (err) { console.error(err); } });
  const rand = () => { try { const a = new Uint32Array(1); crypto.getRandomValues(a); return a[0].toString(36); } catch (e) { return Math.random().toString(36).slice(2, 8); } };
  function newId() {
    let id; do { id = 'pg_' + Date.now().toString(36) + (++seq).toString(36) + rand().slice(0, 5); } while (pages.has(id) || order.includes(id) || id === COVER_ID);
    return id;
  }
  /* true if the document contains any non-blank text (used to decide whether an update may reload the page) */
  function docHasText(n) {
    if (!n) return false;
    if (n.type === 'text') return (n.text || '').trim() !== '';
    return (n.content || []).some(docHasText);
  }

  const docHasContent = n => !!n && (n.type === 'diaryImage' || (n.type === 'text' ? (n.text || '').trim() !== '' : (n.content || []).some(docHasContent)));
  /* "Is there anything on this page worth a warning before it is deleted?" Words, a photo, a website portal, any other block (scrapbook items will be blocks too). */
  const PLAIN = new Set(['doc', 'paragraph', 'heading', 'bulletList', 'orderedList', 'listItem', 'blockquote', 'codeBlock', 'hardBreak']);
  const hasSubstance = n => !!n && (n.type === 'text' ? (n.text || '').trim() !== '' : !!(n.attrs && n.attrs.assetId) || !PLAIN.has(n.type) || (n.content || []).some(hasSubstance));
  const two = n => String(n).padStart(2, '0');
  const ymd = d => d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate());
  const today = () => ymd(new Date());
  function firstText(n) {                                   // first non-empty line of text in a document (an entry's title)
    if (!n) return '';
    if (n.type === 'text') return (n.text || '').trim();
    if (n.type === 'paragraph' || n.type === 'heading') { const t = (n.content || []).map(c => (c.type === 'text' ? c.text : '')).join('').trim(); if (t) return t; }
    for (const c of n.content || []) { const t = firstText(c); if (t) return t; }
    return '';
  }
  function photoNodes(n, out) { if (n && n.type === 'diaryImage' && n.attrs && n.attrs.assetId) out.push(n.attrs); (n && n.content || []).forEach(c => photoNodes(c, out)); return out; }

  /* ----- slots: cover, diary pages, (pad), section pages ----- */
  const padCount = () => (order.length % 2 === 0 ? 1 : 0);
  const diaryEnd = () => order.length + padCount();                         // last slot of the diary chapter
  const pageTotal = () => diaryEnd() + SECTION_PAGES;
  const secOffset = sid => { let o = 0; for (const x of SECTIONS) { if (x.id === sid) return o; o += x.pages; } return -1; };
  const secStart = () => (diaryEnd() + 1) / 2;                              // first spread of the sections (always whole: the chapters start on a left page)
  const isSec = id => typeof id === 'string' && id.startsWith('sec:');
  function slotId(j) {
    if (j < 0) return null; if (j === 0) return COVER_ID; if (j <= order.length) return order[j - 1];
    if (j <= diaryEnd()) return PAD_ID;
    let k = j - diaryEnd() - 1;
    for (const x of SECTIONS) { if (k < x.pages) return 'sec:' + x.id + ':' + k; k -= x.pages; }
    return null;
  }
  function slotOf(id) {
    if (id === COVER_ID) return 0;
    if (id === PAD_ID) return padCount() ? order.length + 1 : -1;
    if (isSec(id)) { const m = /^sec:([a-z]+):(\d+)$/.exec(id), o = m ? secOffset(m[1]) : -1, x = m && SECTIONS.find(q => q.id === m[1]); return o < 0 || +m[2] >= x.pages ? -1 : diaryEnd() + 1 + o + +m[2]; }
    return order.includes(id) ? order.indexOf(id) + 1 : -1;
  }

  for (let i = 0; i < INITIAL_PAGES; i++) order.push(newId());

  window.DiaryDocs = {
    SCHEMA, COVER_ID, PAD_ID, INITIAL_PAGES, MOODS: MOOD_IDS, SECTIONS: SECTIONS.map(x => Object.assign({}, x)), emptyDoc,

    /* ----- structure ----- */
    get pageCount() { return order.length; },                // the diary's own pages (sections and the pad are not counted)
    pageIds: () => order.slice(),
    slotId, slotOf,
    spreadCount: () => Math.floor(pageTotal() / 2) + 1,
    leafCount: () => Math.ceil(pageTotal() / 2),
    spread: s => ({ left: slotId(2 * s), right: slotId(2 * s + 1) }),
    spreadOf: id => { const k = slotOf(id); return k < 0 ? -1 : Math.floor(k / 2); },
    pageNumber: id => { const i = order.indexOf(id); return i < 0 ? null : i + 1; },        // the cover, the pad and section pages have no number
    isCover: id => id === COVER_ID,
    isSection: isSec,                                        // true for section pages and the pad (anything that is not the cover or a diary page)
    isDiaryPage: id => order.includes(id),
    sectionKey: id => (id === PAD_ID ? 'pad' : isSec(id) ? id.slice(4) : null),                // 'calendar:0'

    /* chapters: 'diary' (spreads 0..n) followed by one chapter per section */
    chapterOf(s) {
      const st = secStart(); if (s < st) return 'diary';
      let k = s - st; for (const x of SECTIONS) { if (k < x.pages / 2) return x.id; k -= x.pages / 2; }
      return null;
    },
    chapterRange(id) {
      const st = secStart(); if (id === 'diary') return { first: 0, last: st - 1 };
      let a = st; for (const x of SECTIONS) { if (x.id === id) return { first: a, last: a + x.pages / 2 - 1 }; a += x.pages / 2; }
      return null;
    },
    sectionIndexOf: sid => SECTIONS.findIndex(x => x.id === sid),

    addPage(opts) {                                         // appends a blank page (or inserts it at `at`); returns its id (null when the diary is read-only)
      if (readOnly) return null;
      const id = newId(), at = opts && Number.isInteger(opts.at) ? Math.max(0, Math.min(order.length, opts.at)) : order.length;
      order.splice(at, 0, id); emit({ type: 'pages', action: 'add', id, index: at }); return id;
    },
    removePage(id) {                                        // never removes the cover or the last remaining page
      if (readOnly) return false;
      const i = order.indexOf(id); if (i < 0 || order.length <= 1) return false;
      const hadMemories = extras.memories.some(m => m.pageId === id);
      order.splice(i, 1); pages.delete(id); extras.bookmarks = extras.bookmarks.filter(b => b.pageId !== id); extras.memories = extras.memories.filter(m => m.pageId !== id);   // (its mood and favourite flag are part of the page record and go with it)
      emit({ type: 'pages', action: 'remove', id, index: i }); if (hadMemories) emit({ type: 'extras', what: 'memories' }); return true;
    },
    /* true when deleting the page loses nothing the writer made: no words, photos, portal or other block, no mood / favourite / bookmark / memory */
    pageIsEmpty(id) {
      const r = pages.get(id);
      if (r) {
        if (hasSubstance(r.doc) || r.mood || r.fav) return false;
        const sb = r.scrapbookLayout || r.frames; if (sb && (Array.isArray(sb) ? sb.length : Object.keys(sb).length)) return false;
      }
      return !extras.bookmarks.some(b => b.pageId === id) && !extras.memories.some(m => m.pageId === id);
    },

    /* ----- content ----- */
    has: id => pages.has(id),
    get(id) { return pages.has(id) && pages.get(id).doc ? clone(pages.get(id).doc) : emptyDoc(); },                    // always a fresh copy
    set(id, doc, source) {
      if (readOnly) return false;
      if (id !== COVER_ID && !order.includes(id)) return false;   // never create content for a page that is not in the diary
      const rec = pages.get(id) || { id, kind: 'text', doc: null, updatedAt: 0 };
      rec.doc = clone(doc); rec.updatedAt = Date.now(); if (!rec.date && docHasContent(rec.doc)) rec.date = today(); pages.set(id, rec);
      emit({ type: 'change', id, source: source || null }); return true;
    },
    hasText: id => pages.has(id) && docHasText(pages.get(id).doc),
    hasContent: id => pages.has(id) && docHasContent(pages.get(id).doc),
    anyText: () => [...pages.values()].some(r => docHasText(r.doc)),

    /* ----- entries: date, entry mood, favourite (stored on the page record, so they travel with the page) ----- */
    today,
    meta(id) {
      const r = pages.get(id);
      return { date: r ? (r.date || (docHasContent(r.doc) ? ymd(new Date(r.updatedAt || Date.now())) : null)) : null, mood: r && MOOD_IDS.includes(r.mood) ? r.mood : null, fav: !!(r && r.fav) };
    },
    setMeta(id, patch) {
      if (readOnly || !order.includes(id) || !patch) return false;
      const rec = pages.get(id) || { id, kind: 'text', doc: null, updatedAt: 0 };
      if ('date' in patch) { if (patch.date !== null && !DATE_RE.test(patch.date)) return false; if (patch.date) rec.date = patch.date; else delete rec.date; }
      if ('mood' in patch) { if (patch.mood !== null && !MOOD_IDS.includes(patch.mood)) return false; if (patch.mood) rec.mood = patch.mood; else delete rec.mood; }
      if ('fav' in patch) { if (patch.fav) rec.fav = true; else delete rec.fav; }
      if (!rec.doc) rec.doc = emptyDoc();
      pages.set(id, rec); emit({ type: 'meta', id }); return true;
    },
    titleOf(id) { const r = pages.get(id), t = r ? firstText(r.doc) : ''; return t ? (t.length > 52 ? t.slice(0, 50).trimEnd() + '\u2026' : t) : (r && photoNodes(r.doc, []).length ? 'Photo' : 'Untitled'); },
    photosOf: id => (pages.has(id) ? photoNodes(pages.get(id).doc, []) : []),
    entries() {                                              // every page that holds writing or a photo, oldest first (date, then page order)
      const out = [];
      order.forEach((id, i) => { if (!docHasContent(pages.has(id) && pages.get(id).doc)) return; const m = this.meta(id); out.push({ id, page: i + 1, date: m.date, mood: m.mood, fav: m.fav, title: this.titleOf(id), photos: photoNodes(pages.get(id).doc, []).length }); });
      return out.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : a.page - b.page));
    },
    firstBlankPage() { return order.find(id => !docHasContent(pages.has(id) && pages.get(id).doc) && !(pages.get(id) && pages.get(id).date)) || null; },

    /* ----- diary-wide extras: daily moods, bookmarks, memories ----- */
    daily: d => extras.dailyMood[d] || null,
    dailyMoods: () => clone(extras.dailyMood),
    setDaily(d, mood) {
      if (readOnly || !DATE_RE.test(d || '') || (mood !== null && !MOOD_IDS.includes(mood))) return false;
      if (mood) extras.dailyMood[d] = mood; else delete extras.dailyMood[d]; emit({ type: 'extras', what: 'daily' }); return true;
    },
    bookmarks: () => extras.bookmarks.filter(b => order.includes(b.pageId)).map(clone),
    isBookmarked: id => extras.bookmarks.some(b => b.pageId === id),
    toggleBookmark(id) {
      if (readOnly || !order.includes(id)) return this.isBookmarked(id);
      const i = extras.bookmarks.findIndex(b => b.pageId === id);
      if (i >= 0) extras.bookmarks.splice(i, 1); else extras.bookmarks.push({ id: 'bm_' + Date.now().toString(36) + rand().slice(0, 4), pageId: id, createdAt: Date.now() });
      emit({ type: 'extras', what: 'bookmarks' }); return i < 0;
    },
    removeBookmark(bid) { if (readOnly) return; const n = extras.bookmarks.length; extras.bookmarks = extras.bookmarks.filter(b => b.id !== bid); if (extras.bookmarks.length !== n) emit({ type: 'extras', what: 'bookmarks' }); },
    memories: () => extras.memories.map(clone),
    memoryFor: (assetId, pageId) => extras.memories.find(m => m.assetId === assetId && m.pageId === pageId) || null,
    toggleMemory(assetId, pageId) {                          // manual only: nothing is ever added to Memories automatically
      if (readOnly) return !!this.memoryFor(assetId, pageId);
      if (!assetId || !order.includes(pageId)) return false;
      const m = this.memoryFor(assetId, pageId);
      if (m) extras.memories = extras.memories.filter(x => x !== m);
      else extras.memories.push({ id: 'mem_' + Date.now().toString(36) + rand().slice(0, 4), assetId, pageId, date: this.meta(pageId).date, createdAt: Date.now() });
      emit({ type: 'extras', what: 'memories' }); return !m;
    },
    removeMemory(mid) { if (readOnly) return; const n = extras.memories.length; extras.memories = extras.memories.filter(m => m.id !== mid); if (extras.memories.length !== n) emit({ type: 'extras', what: 'memories' }); },

    /* ----- settings (display options, not content) ----- */
    getSetting: k => settings[k],
    setSetting(k, v) { if (readOnly || !(k in settings) || settings[k] === v) return; settings[k] = v; emit({ type: 'settings', key: k, value: v }); },

    /* ----- who may change the diary ----- */
    setReadOnly(b) { readOnly = !!b; emit({ type: 'access', readOnly }); },
    get readOnly() { return readOnly; },
    canEdit: () => !readOnly,

    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    export() { return { schema: SCHEMA, coverId: COVER_ID, order: order.slice(), settings: clone(settings), extras: clone(extras), pages: [...pages.values()].map(clone) }; },
    import(data) {
      if (!data || data.schema !== SCHEMA || !Array.isArray(data.order) || !data.order.length) throw new Error('Unsupported diary data');
      pages.clear(); order.length = 0; data.order.forEach(id => order.push(id));
      (data.pages || []).forEach(r => { if (r.id === COVER_ID || order.includes(r.id)) pages.set(r.id, clone(r)); });
      Object.assign(settings, data.settings || {});
      const x = data.extras && typeof data.extras === 'object' ? data.extras : {}, e = newExtras();                // older backups have none; damaged parts are dropped, never fatal
      if (x.dailyMood && typeof x.dailyMood === 'object') Object.keys(x.dailyMood).forEach(d => { if (DATE_RE.test(d) && MOOD_IDS.includes(x.dailyMood[d])) e.dailyMood[d] = x.dailyMood[d]; });
      if (Array.isArray(x.bookmarks)) e.bookmarks = x.bookmarks.filter(b => b && typeof b.id === 'string' && order.includes(b.pageId)).map(clone);
      if (Array.isArray(x.memories)) e.memories = x.memories.filter(m => m && typeof m.id === 'string' && typeof m.assetId === 'string' && typeof m.pageId === 'string').map(clone);
      extras = e; emit({ type: 'import' });
    }
  };
})();

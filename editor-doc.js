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

   Everything is in memory only: the next phase swaps load/save for IndexedDB. export()/import() already use the plain-JSON shape that phase will store. */
(() => {
  'use strict';
  const SCHEMA = 2, COVER_ID = 'cover-inside';
  /* A new diary starts as a blank book of 10 sheets (20 pages): that is what the 3D page block (0.34 thick) physically is, so one sheet is ~0.034 thick and
     turning a page moves one sheet, not a slab. Visitors add more pages from there. */
  const INITIAL_PAGES = 20;

  const pages = new Map();            // id -> record (created on first write; a page with no record is simply empty)
  const order = [];                   // numbered pages, in reading order
  const settings = { pageNumbers: true };
  const listeners = new Set();
  let seq = 0;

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

  const slotId = j => (j < 0 ? null : j === 0 ? COVER_ID : order[j - 1] || null);
  const slotOf = id => (id === COVER_ID ? 0 : order.includes(id) ? order.indexOf(id) + 1 : -1);   // -1 when unknown

  for (let i = 0; i < INITIAL_PAGES; i++) order.push(newId());

  window.DiaryDocs = {
    SCHEMA, COVER_ID, INITIAL_PAGES, emptyDoc,

    /* ----- structure ----- */
    get pageCount() { return order.length; },
    pageIds: () => order.slice(),
    slotId, slotOf,
    spreadCount: () => Math.floor(order.length / 2) + 1,
    leafCount: () => Math.ceil(order.length / 2),
    spread: s => ({ left: slotId(2 * s), right: slotId(2 * s + 1) }),
    spreadOf: id => { const k = slotOf(id); return k < 0 ? -1 : Math.floor(k / 2); },
    pageNumber: id => { const i = order.indexOf(id); return i < 0 ? null : i + 1; },        // the cover has no number
    isCover: id => id === COVER_ID,

    addPage(opts) {                                         // appends a blank page (or inserts it at `at`); returns its id
      const id = newId(), at = opts && Number.isInteger(opts.at) ? Math.max(0, Math.min(order.length, opts.at)) : order.length;
      order.splice(at, 0, id); emit({ type: 'pages', action: 'add', id, index: at }); return id;
    },
    removePage(id) {                                        // never removes the cover or the last remaining page
      const i = order.indexOf(id); if (i < 0 || order.length <= 1) return false;
      order.splice(i, 1); pages.delete(id); emit({ type: 'pages', action: 'remove', id, index: i }); return true;
    },

    /* ----- content ----- */
    has: id => pages.has(id),
    get(id) { return pages.has(id) ? clone(pages.get(id).doc) : emptyDoc(); },                    // always a fresh copy
    set(id, doc, source) {
      if (id !== COVER_ID && !order.includes(id)) return false;   // never create content for a page that is not in the diary
      const rec = pages.get(id) || { id, kind: 'text', doc: null, updatedAt: 0 };
      rec.doc = clone(doc); rec.updatedAt = Date.now(); pages.set(id, rec);
      emit({ type: 'change', id, source: source || null }); return true;
    },
    hasText: id => pages.has(id) && docHasText(pages.get(id).doc),
    anyText: () => [...pages.values()].some(r => docHasText(r.doc)),

    /* ----- settings (display options, not content) ----- */
    getSetting: k => settings[k],
    setSetting(k, v) { if (!(k in settings) || settings[k] === v) return; settings[k] = v; emit({ type: 'settings', key: k, value: v }); },

    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    export() { return { schema: SCHEMA, coverId: COVER_ID, order: order.slice(), settings: clone(settings), pages: [...pages.values()].map(clone) }; },
    import(data) {
      if (!data || data.schema !== SCHEMA || !Array.isArray(data.order) || !data.order.length) throw new Error('Unsupported diary data');
      pages.clear(); order.length = 0; data.order.forEach(id => order.push(id));
      (data.pages || []).forEach(r => { if (r.id === COVER_ID || order.includes(r.id)) pages.set(r.id, clone(r)); });
      Object.assign(settings, data.settings || {}); emit({ type: 'import' });
    }
  };
})();

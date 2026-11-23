/* Diary of — page content store (DATA ONLY: no DOM, no Tiptap).

   One record per physical page; each holds that page's own Tiptap/ProseMirror JSON document:
       PageRecord { id: 'page-0', kind: 'text', doc: { type:'doc', content:[...] }, updatedAt: <ms> }
   Which pages sit on the open book is a separate list, so the same API keeps working when page turning arrives:
       spreads[i] = { left: 'page-<2i>', right: 'page-<2i+1>' }          (today only spread 0 exists)

   Content lives in memory only, on purpose: the next phase replaces load/save with IndexedDB. Nothing here touches localStorage or any other
   storage, so there is nothing to conflict with it. export()/import() already use the plain-JSON shape that phase can persist as-is.
   Future kinds ('scrapbook', images, captions, frames) add fields to the record; 'text' pages stay valid.  */
(() => {
  'use strict';
  const SCHEMA = 1;
  const pages = new Map();            // id -> record
  const spreads = [];                 // [{left,right}]
  const listeners = new Set();

  const emptyDoc = () => ({ type: 'doc', content: [{ type: 'paragraph' }] });
  const clone = o => JSON.parse(JSON.stringify(o));
  const emit = (e) => listeners.forEach(fn => { try { fn(e); } catch (err) { console.error(err); } });

  /* true if the document contains any non-blank text (used to decide whether an update may reload the page) */
  function docHasText(n) {
    if (!n) return false;
    if (n.type === 'text') return (n.text || '').trim() !== '';
    return (n.content || []).some(docHasText);
  }

  function ensureSpread(i) {
    while (spreads.length <= i) { const k = spreads.length; spreads.push({ left: 'page-' + 2 * k, right: 'page-' + (2 * k + 1) }); }
    return spreads[i];
  }
  ensureSpread(0);

  window.DiaryDocs = {
    SCHEMA, emptyDoc,
    ensureSpread, spread: i => ensureSpread(i), get spreadCount() { return spreads.length; },
    has: id => pages.has(id),
    get(id) { return pages.has(id) ? clone(pages.get(id).doc) : emptyDoc(); },                    // always a fresh copy
    set(id, doc, source) {
      const rec = pages.get(id) || { id, kind: 'text', doc: null, updatedAt: 0 };
      rec.doc = clone(doc); rec.updatedAt = Date.now(); pages.set(id, rec);
      emit({ type: 'change', id, source: source || null });
    },
    hasText: id => pages.has(id) && docHasText(pages.get(id).doc),
    anyText: () => [...pages.values()].some(r => docHasText(r.doc)),
    onChange(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    export() { return { schema: SCHEMA, spreads: clone(spreads), pages: [...pages.values()].map(clone) }; },
    import(data) {
      if (!data || data.schema !== SCHEMA) throw new Error('Unsupported diary data');
      pages.clear(); spreads.length = 0; (data.spreads || []).forEach((s, i) => { ensureSpread(i); Object.assign(spreads[i], s); });
      ensureSpread(0); (data.pages || []).forEach(r => pages.set(r.id, clone(r))); emit({ type: 'import' });
    }
  };
})();

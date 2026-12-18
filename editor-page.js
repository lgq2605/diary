/* Diary of — one Tiptap editor per physical page (needs vendor/tiptap.js and editor-doc.js).
   This is the whole "writing engine" of a page: Tiptap, the page's JSON document and the keep-it-on-the-paper guard.
   It knows nothing about the 3D camera, the toolbar or storage, so photo/scrapbook pages can later be mounted next to it.

   The guard: after every change the real rendered height of the text is measured against the writing area. A change that would make the text
   overflow is undone (the editor state is put back to the last good one, history included) and onBlocked() fires; an already-overflowing page can
   still be edited as long as the edit does not make it worse. While an IME composition is running (Vietnamese Telex/VNI, CJK…) nothing is
   reverted mid-composition; the check runs when it ends. */
(() => {
  'use strict';
  const TT = window.DiaryTiptap, Docs = window.DiaryDocs;
  if (!TT || !Docs) return;
  const EPS = .75;                                  // px of tolerance for sub-pixel layout

  /* Text pasted from elsewhere brings its own fonts/sizes/colours (in px, which would not scale with the page): keep its structure, drop its styling.
     Text copied from a diary page (marked data-pm-slice by ProseMirror) keeps everything. */
  function cleanPaste(html) {
    if (/data-pm-slice/.test(html)) return html;
    const t = document.createElement('template'); t.innerHTML = html;
    t.content.querySelectorAll('font').forEach(el => el.replaceWith(...el.childNodes));
    t.content.querySelectorAll('*').forEach(el => ['style', 'class', 'face', 'size', 'color', 'bgcolor', 'align', 'width', 'height'].forEach(a => el.removeAttribute(a)));
    return t.innerHTML;
  }

  function create(o) {
    const host = o.host;                            // the page's writing area (fixed size, overflow clipped)
    let editor = null, pageId = null, editable = false, lastGood = null, lastGoodH = 0, full = false;

    const pitch = () => parseFloat(host.style.getPropertyValue('--pitch')) || 24;
    const height = () => (editor ? editor.view.dom.offsetHeight : 0);
    function measure() {                            // "full" = no room left for another line
      const cap = host.clientHeight, isFull = cap > 0 && cap - height() < pitch() * .98;
      if (isFull !== full) { full = isFull; o.onFull && o.onFull(o.id, full); }
    }
    function guard() {                              // returns true if the current state is accepted
      const h = height(), cap = host.clientHeight;
      if (cap > 0 && h > cap + EPS && h > lastGoodH + EPS) {
        editor.view.updateState(lastGood);          // back to the last good state (doc, selection and undo history)
        measure(); o.onBlocked && o.onBlocked(o.id); o.onState && o.onState(o.id);
        return false;
      }
      lastGood = editor.state; lastGoodH = height(); Docs.set(pageId, editor.getJSON(), o.id); measure();
      return true;
    }

    function mount(id) {
      destroy(); pageId = id;
      editor = new TT.Editor({
        element: host, extensions: TT.createExtensions(), content: Docs.get(id), editable,
        editorProps: {
          attributes: { class: 'ed-prose', role: 'textbox', 'aria-multiline': 'true', 'aria-label': o.label || 'Page', spellcheck: 'true', autocapitalize: 'sentences' },
          transformPastedHTML: cleanPaste,
          handlePaste: (v, e) => { const f = window.DiaryImages && DiaryImages.imageFiles(e.clipboardData && e.clipboardData.files); if (f && f.length) { e.preventDefault(); DiaryImages.insertFiles(editor, f); return true; } return false; },
          handleDrop: (v, e) => { const f = window.DiaryImages && DiaryImages.imageFiles(e.dataTransfer && e.dataTransfer.files); if (f && f.length) { e.preventDefault(); DiaryImages.insertFiles(editor, f); return true; } return false; }
        },
        onFocus: () => o.onFocus && o.onFocus(o.id),
        onTransaction: () => o.onState && o.onState(o.id),
        onUpdate: () => { if (editor.view.composing) measure(); else guard(); }
      });
      lastGood = editor.state; lastGoodH = height(); measure();
    }
    /* Take whatever the editor shows into the document RIGHT NOW. While an IME composition (Vietnamese Telex/VNI, CJK) is running, onUpdate only measures and the
       real save waits for compositionend + a timer; if the editor were rebuilt in between (a page turn, a tab) that last syllable would be lost. The same overflow
       rule as guard() applies: a state that does not fit is put back to the last good one instead of being saved. */
    function commit() {
      if (!editor || !pageId || Docs.slotOf(pageId) < 0) return;                 // (a page that was removed must not be written back)
      const h = height(), cap = host.clientHeight;
      if (cap > 0 && h > cap + EPS && h > lastGoodH + EPS) { editor.view.updateState(lastGood); measure(); return; }
      const cur = editor.getJSON();
      if (JSON.stringify(cur) !== JSON.stringify(Docs.get(pageId))) { lastGood = editor.state; lastGoodH = height(); Docs.set(pageId, cur, o.id); }
    }
    function destroy() { commit(); if (editor) { editor.destroy(); editor = null; } host.textContent = ''; full = false; }
    /* The page is being deleted: drop the editor WITHOUT saving it (no commit, and a pending composition timer finds no editor and does nothing) */
    function abandon() { if (editor) { editor.destroy(); editor = null; } host.textContent = ''; full = false; pageId = null; }
    host.addEventListener('compositionend', () => setTimeout(() => { if (editor) guard(); }, 0));

    return {
      id: o.id, mount, destroy, commit, abandon,
      get editor() { return editor; }, get pageId() { return pageId; }, get editable() { return editable; },
      isFull: () => full, recheck: () => editor && measure(),
      setEditable(b) {
        editable = !!b && Docs.canEdit(); if (!editor) return; editor.setEditable(editable);   // a view-only visitor never gets an editable page, whatever asked
        if (!editable) {                                                          // blur synchronously and only if focused: Tiptap's blur command is deferred a frame and could land after a later focus()
          if (editor.view.hasFocus()) editor.view.dom.blur();
          const s = window.getSelection(); if (s && s.anchorNode && host.contains(s.anchorNode)) s.removeAllRanges();
        }
      },
      /* the caret/selection, so navigation can bring the writer back to exactly where they were */
      getSelection() {
        if (!editor) return null;
        const ds = window.getSelection();                                         // the real caret: ProseMirror's own state learns of native selection moves a moment later
        if (editor.view.hasFocus() && ds && ds.rangeCount && editor.view.dom.contains(ds.anchorNode) && editor.view.dom.contains(ds.focusNode)) {
          try { const a = editor.view.posAtDOM(ds.anchorNode, ds.anchorOffset), f = editor.view.posAtDOM(ds.focusNode, ds.focusOffset); return { from: Math.min(a, f), to: Math.max(a, f) }; } catch (e) { /* fall through */ }
        }
        const { from, to } = editor.state.selection; return { from, to };
      },
      /* Focus the editor with the caret at 'start', 'end' or a remembered {from,to}. Done synchronously on purpose: Tiptap's own focus() command defers the
         real DOM focus to a later animation frame, which can fire after the visitor has already clicked into another page and steal the focus back. */
      focus(where) {
        if (!editor || !editable) return;
        const { state, view } = editor, Sel = state.selection.constructor;
        let sel;
        try {
          if (where && typeof where === 'object') {
            const max = state.doc.content.size, from = Math.max(0, Math.min(max, where.from)), to = Math.max(from, Math.min(max, where.to));
            sel = Sel.create(state.doc, from, to);
          } else sel = where === 'start' ? Sel.atStart(state.doc) : Sel.atEnd(state.doc);
        } catch (e) { sel = Sel.atEnd(state.doc); }
        view.dispatch(state.tr.setSelection(sel)); view.focus();
      }
    };
  }
  window.DiaryPage = { create };
})();

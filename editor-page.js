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
          transformPastedHTML: cleanPaste
        },
        onFocus: () => o.onFocus && o.onFocus(o.id),
        onTransaction: () => o.onState && o.onState(o.id),
        onUpdate: () => { if (editor.view.composing) measure(); else guard(); }
      });
      lastGood = editor.state; lastGoodH = height(); measure();
    }
    function destroy() { if (editor) { editor.destroy(); editor = null; } host.textContent = ''; full = false; }
    host.addEventListener('compositionend', () => setTimeout(() => { if (editor) guard(); }, 0));

    return {
      id: o.id, mount, destroy,
      get editor() { return editor; }, get pageId() { return pageId; }, get editable() { return editable; },
      isFull: () => full, recheck: () => editor && measure(),
      setEditable(b) {
        editable = !!b; if (!editor) return; editor.setEditable(editable);
        if (!editable) { editor.commands.blur(); const s = getSelection(); if (s && s.anchorNode && host.contains(s.anchorNode)) s.removeAllRanges(); }
      },
      focus(where) {                                  // Tiptap's own focus() defers the DOM focus to the next animation frame, so also focus right away
        if (!editor || !editable) return;
        editor.chain().focus(where === undefined ? 'end' : where).run(); editor.view.focus();
      }
    };
  }
  window.DiaryPage = { create };
})();

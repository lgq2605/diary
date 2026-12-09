/* Diary of — the Tiptap bundle (source). Build with `npm run build` in tools/ -> ../vendor/tiptap.js (committed, loaded by a plain <script>).
   Exposes window.DiaryTiptap = { Editor, createExtensions, INDENT_MAX, version }.

   Extension choices (all Tiptap 3.35.0, MIT; checked for duplicates):
   - StarterKit already contains Document, Paragraph, Text, Heading, Bold, Italic, Underline, Strike, lists, HardBreak and UndoRedo (history),
     so there is NO separate Underline / History package. Switched off: blockquote, code, codeBlock, horizontalRule, link (no UI for them, and their
     Markdown-style input rules would surprise a diary writer), trailingNode (it appends a phantom empty paragraph after lists/headings, which would
     corrupt the "page is full" measurement), dropcursor/gapcursor (they position DOM from screen coordinates, which breaks under the page's
     perspective transform; there are no non-text nodes yet).
   - TextStyle, FontFamily, FontSize and Color all live in @tiptap/extension-text-style in v3 (do not install extension-color / extension-font-family).
   - Highlight (multicolor), TextAlign, Subscript, Superscript are separate packages (sub/superscript are made mutually exclusive below); Placeholder comes from @tiptap/extensions (already a StarterKit dependency).
   - Indent is a tiny custom extension below (Tiptap has no free one). */
import { Editor, Extension, Node } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import { TextStyle, FontFamily, FontSize, Color } from '@tiptap/extension-text-style'
import Highlight from '@tiptap/extension-highlight'
import TextAlign from '@tiptap/extension-text-align'
import Subscript from '@tiptap/extension-subscript'
import Superscript from '@tiptap/extension-superscript'
import { Placeholder } from '@tiptap/extensions'

const INDENT_MAX = 6, INDENT_STEP_EM = 1.6

/* In Tiptap 3 the two marks are NOT mutually exclusive out of the box, so a word could end up both raised and lowered. Make each exclude the other. */
const SubscriptExclusive = Subscript.extend({ excludes: 'superscript' })
const SuperscriptExclusive = Superscript.extend({ excludes: 'subscript' })

/* Indentation. Paragraphs and headings get an `indent` level (0..6, stored in the JSON, rendered as margin-left in em so it scales with the page).
   Inside a list the same commands sink/lift the list item instead, which is the behaviour people expect. Tab / Shift+Tab keep their built-in list meaning
   and are otherwise left to the browser so keyboard users can still leave the editor; Mod-] / Mod-[ indent anywhere. */
const Indent = Extension.create({
  name: 'indent',
  addOptions() { return { types: ['paragraph', 'heading'] } },
  addGlobalAttributes() {
    return [{
      types: this.options.types,
      attributes: {
        indent: {
          default: 0,
          parseHTML: el => Math.max(0, Math.min(INDENT_MAX, parseInt(el.getAttribute('data-indent') || '0', 10) || 0)),
          renderHTML: a => (a.indent > 0 ? { 'data-indent': a.indent, style: 'margin-left:' + (a.indent * INDENT_STEP_EM).toFixed(2) + 'em' } : {})
        }
      }
    }]
  },
  addCommands() {
    const shift = d => ({ state, tr, dispatch, editor }) => {
      if (editor.isActive('listItem')) return d > 0 ? editor.commands.sinkListItem('listItem') : editor.commands.liftListItem('listItem')
      let changed = false
      state.doc.nodesBetween(state.selection.from, state.selection.to, (node, pos) => {
        if (!this.options.types.includes(node.type.name)) return
        const next = Math.max(0, Math.min(INDENT_MAX, (node.attrs.indent || 0) + d))
        if (next !== (node.attrs.indent || 0)) { tr.setNodeMarkup(pos, undefined, { ...node.attrs, indent: next }); changed = true }
      })
      if (changed && dispatch) dispatch(tr)
      return changed
    }
    return { indent: () => shift(1), outdent: () => shift(-1) }
  },
  addKeyboardShortcuts() {
    return { 'Mod-]': () => this.editor.commands.indent(), 'Mod-[': () => this.editor.commands.outdent() }
  }
})


/* A photo. The document holds only a reference (assetId) to a Blob kept in IndexedDB by diary-store.js, plus its natural size (so the layout height is known
   before the file loads and the page-full guard measures correctly), a width in % of the writing area, an alignment and a caption. The view resolves the
   image lazily; if the asset is missing it shows a placeholder instead of failing. */
const DiaryImage = Node.create({
  name: 'diaryImage', group: 'block', atom: true, draggable: true, selectable: true,
  addAttributes() { return { assetId: { default: null }, nw: { default: 4 }, nh: { default: 3 }, width: { default: 100 }, align: { default: 'center' }, caption: { default: '' } } },
  parseHTML() { return [{ tag: 'figure[data-asset-id]', getAttrs: el => ({ assetId: el.getAttribute('data-asset-id'), nw: +el.getAttribute('data-nw') || 4, nh: +el.getAttribute('data-nh') || 3, width: +el.getAttribute('data-width') || 100, align: el.getAttribute('data-align') || 'center', caption: el.getAttribute('data-caption') || '' }) }] },
  renderHTML({ node }) {
    const a = node.attrs
    return ['figure', { class: 'ed-fig', 'data-asset-id': a.assetId, 'data-nw': a.nw, 'data-nh': a.nh, 'data-width': a.width, 'data-align': a.align, 'data-caption': a.caption, style: '--fw:' + a.width + '%;--ar:' + a.nw + '/' + a.nh }, ['img', { alt: a.caption || 'Photo' }]]
  },
  addNodeView() {
    const SV = d => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + d + '</svg>'
    const IC = { l: SV('<path d="M4 6h16M4 12h9M4 18h13"/>'), c: SV('<path d="M4 6h16M7.5 12h9M5.5 18h13"/>'), r: SV('<path d="M4 6h16M11 12h9M7 18h13"/>'),
                 rep: SV('<path d="M5 12a7 7 0 0 1 12-4.9L19 9M19 4.5V9h-4.5M19 12a7 7 0 0 1-12 4.9L5 15M5 19.5V15h4.5"/>'), del: SV('<path d="M6 6l12 12M18 6L6 18"/>') }
    const el = (t, c) => { const e = document.createElement(t); if (c) e.className = c; return e }
    /* ONE floating tool bar shared by every photo (align, replace, remove, caption). It lives outside the 3D page on purpose: on a phone the page is only
       ~150 px wide, so a bar attached to the photo would spill over the neighbouring page or the page-turn zones and could not be tapped. */
    let bar = null, capIn = null, aligns = [], active = null
    const sync = () => { if (!active || !bar) return; const a = active.attrs(); aligns.forEach((b, k) => b.classList.toggle('on', a.align === ['left', 'center', 'right'][k])); if (document.activeElement !== capIn) capIn.value = a.caption || '' }
    const hideBar = v => { if (active === v) { active = null; if (bar) bar.hidden = true } }
    const showBar = v => {
      if (!bar) {
        bar = el('div', 'ed-figbar'); bar.setAttribute('role', 'toolbar'); bar.setAttribute('aria-label', 'Photo tools')
        bar.addEventListener('mousedown', e => { if (e.target !== capIn) e.preventDefault() })        // keep the editor's focus and selection
        const row = el('div', 'ed-figrow'), btn = (cls, label, icon, fn) => { const b = el('button', 'ed-figb ' + cls); b.type = 'button'; b.title = label; b.setAttribute('aria-label', label); b.innerHTML = icon; b.addEventListener('click', e => { e.preventDefault(); if (active) fn(active) }); return b }
        aligns = ['left', 'center', 'right'].map((a, k) => btn('ed-al-' + a, 'Align ' + a, IC['lcr'[k]], w => w.set({ align: a })))
        row.append(...aligns, btn('ed-rep', 'Replace photo', IC.rep, w => w.replace()), btn('ed-del', 'Remove photo', IC.del, w => w.remove()))
        capIn = el('input', 'ed-capin'); capIn.type = 'text'; capIn.maxLength = 160; capIn.placeholder = 'Add a caption\u2026'; capIn.setAttribute('aria-label', 'Photo caption')
        capIn.addEventListener('change', () => { if (active) active.set({ caption: capIn.value.trim() }) })
        capIn.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') { e.preventDefault(); capIn.blur() } else if (e.key === 'Escape') { capIn.value = active ? active.attrs().caption || '' : ''; capIn.blur() } })
        bar.append(row, capIn); document.body.appendChild(bar)
      }
      active = v; bar.hidden = false; sync()
    }
    return ({ node, editor, getPos }) => {
      let cur = node, shown = null
      const dom = el('figure', 'ed-fig'), wrap = el('div', 'ed-imgwrap'), img = el('img'), cap = el('figcaption', 'ed-cap')
      const grips = ['tl', 'tr', 'bl', 'br'].map(c => { const g = el('i', 'ed-grip ' + c); g.title = 'Drag to resize'; return g })
      img.draggable = false; wrap.append(img, ...grips); dom.append(wrap, cap)
      /* returns false when the page-full guard undid the change (e.g. a bigger photo or a caption that no longer fits); the visitor is told why */
      const set = attrs => {
        const pos = getPos(); if (typeof pos !== 'number') return false
        editor.view.dispatch(editor.state.tr.setNodeMarkup(pos, undefined, Object.assign({}, cur.attrs, attrs)))
        const now = editor.state.doc.nodeAt(pos), ok = !!now && now.type === cur.type && Object.keys(attrs).every(k => now.attrs[k] === attrs[k])
        if (!ok && window.DiaryStore && DiaryStore.notice) DiaryStore.notice('There is no room on this page for that change')
        requestAnimationFrame(paint); return ok
      }
      const self = {
        attrs: () => cur.attrs, set,
        remove() { const pos = getPos(); if (typeof pos === 'number') editor.view.dispatch(editor.state.tr.delete(pos, pos + cur.nodeSize)) },
        async replace() { const r = window.DiaryImages && await DiaryImages.choose(); if (r && !set({ assetId: r.id, nw: r.w, nh: r.h }) && window.DiaryStore && DiaryStore.deleteAsset) DiaryStore.deleteAsset(r.id) }
      }
      function paint() {
        const a = cur.attrs
        dom.setAttribute('data-align', a.align); dom.style.setProperty('--fw', a.width + '%'); dom.style.setProperty('--ar', a.nw + '/' + a.nh)
        dom.classList.toggle('ed-has-cap', !!a.caption); cap.textContent = a.caption || ''; img.alt = a.caption || 'Photo'
        const S = window.DiaryStore
        if (a.assetId !== shown) { shown = a.assetId; dom.classList.remove('ed-fig-missing'); img.removeAttribute('src')
          if (S && a.assetId) S.assetURL(a.assetId).then(u => { if (shown !== a.assetId) return; if (u) img.src = u; else dom.classList.add('ed-fig-missing') }); else dom.classList.add('ed-fig-missing') }
        if (active === self) sync()
      }
      /* A tap on a touch screen reaches the photo as mouse events too, but ProseMirror does not always turn it into a node selection there: select explicitly. */
      dom.addEventListener('click', e => { if (!editor.isEditable || (e.target.closest && e.target.closest('.ed-grip'))) return; const pos = getPos(); if (typeof pos === 'number') editor.commands.setNodeSelection(pos) })
      grips.forEach(grip => grip.addEventListener('pointerdown', e => {
        e.preventDefault(); e.stopPropagation(); try { grip.setPointerCapture(e.pointerId) } catch (err) { /* synthetic pointers cannot be captured */ }
        const host = dom.parentElement, hostW = host.clientWidth || 1, k = dom.offsetWidth / (dom.getBoundingClientRect().width || 1)    // screen px -> page px (the page is in 3D)
        const x0 = e.clientX, w0 = dom.offsetWidth, dir = grip.classList.contains('tl') || grip.classList.contains('bl') ? -1 : 1     // left handles grow when dragged left
        const mul = cur.attrs.align === 'center' ? 2 : 1                                                                           // a centred photo grows on both sides
        let pct = cur.attrs.width
        const mv = ev => { pct = Math.max(12, Math.min(100, Math.round((w0 + (ev.clientX - x0) * k * dir * mul) / hostW * 100))); dom.style.setProperty('--fw', pct + '%') }
        const up = () => { grip.removeEventListener('pointermove', mv); grip.removeEventListener('pointerup', up); grip.removeEventListener('pointercancel', up); if (pct !== cur.attrs.width) set({ width: pct }); else paint() }
        grip.addEventListener('pointermove', mv); grip.addEventListener('pointerup', up); grip.addEventListener('pointercancel', up)
      }))
      paint()
      return {
        dom,
        update(n) { if (n.type !== cur.type) return false; cur = n; paint(); if (active === self && !editor.isEditable) { hideBar(self); dom.classList.remove('ed-sel') } return true },
        selectNode() { if (editor.isEditable) { dom.classList.add('ed-sel'); showBar(self) } }, deselectNode() { dom.classList.remove('ed-sel'); hideBar(self) },
        destroy() { hideBar(self) },
        stopEvent: e => !!(e.target && e.target.closest && e.target.closest('.ed-grip')),
        ignoreMutation: () => true
      }
    }
  },
  addCommands() {
    /* Insert AFTER a currently selected photo (otherwise the new photo would replace it), and leave an empty paragraph behind it for the caret. */
    return { insertDiaryImage: attrs => ({ state, commands }) => commands.insertContentAt(state.selection.node ? state.selection.to : state.selection.from, [{ type: 'diaryImage', attrs }, { type: 'paragraph' }]) }
  }
})

/* A website portal: a picture of an independent website (Websites/<folder>/) placed on the paper like a photo. The document holds only the registered
   website id plus how it is shown (width in % of the writing area, alignment, caption) and an optional custom preview picture. The custom preview is stored
   under the attribute name `assetId` ON PURPOSE: diary-store.js keeps, sweeps and backs up photos by looking for "assetId":"..." in the page documents.
   All the behaviour (preview, click to enter, edit bar) lives in portal.js (window.DiaryPortal.nodeView), which is plain code that needs no rebuild;
   if portal.js is missing the node still renders as an inert, correctly sized placeholder, so a page never fails to load. */
const WebsitePortal = Node.create({
  name: 'websitePortal', group: 'block', atom: true, draggable: false, selectable: true,
  addAttributes() { return { websiteId: { default: '' }, assetId: { default: null }, nw: { default: 0 }, nh: { default: 0 }, width: { default: 80 }, align: { default: 'center' }, caption: { default: '' } } },
  parseHTML() { return [{ tag: 'figure[data-website-id]', getAttrs: el => ({ websiteId: el.getAttribute('data-website-id') || '', assetId: el.getAttribute('data-asset-id') || null, nw: +el.getAttribute('data-nw') || 0, nh: +el.getAttribute('data-nh') || 0, width: +el.getAttribute('data-width') || 80, align: el.getAttribute('data-align') || 'center', caption: el.getAttribute('data-caption') || '' }) }] },
  renderHTML({ node }) {
    const a = node.attrs
    return ['figure', { class: 'ed-fig ed-portal', 'data-website-id': a.websiteId, 'data-asset-id': a.assetId || '', 'data-nw': a.nw, 'data-nh': a.nh, 'data-width': a.width, 'data-align': a.align, 'data-caption': a.caption, style: '--fw:' + a.width + '%;--ar:' + (a.nw && a.nh ? a.nw + '/' + a.nh : '16/10') }, ['div', { class: 'pt-door' }]]
  },
  addNodeView() {
    return ctx => {
      const P = window.DiaryPortal
      if (P && P.nodeView) return P.nodeView(ctx)
      const dom = document.createElement('figure'); dom.className = 'ed-fig ed-portal pt-inert'
      const a = ctx.node.attrs; dom.setAttribute('data-align', a.align); dom.style.setProperty('--fw', a.width + '%'); dom.style.setProperty('--ar', a.nw && a.nh ? a.nw + '/' + a.nh : '16/10')
      const door = document.createElement('div'); door.className = 'pt-door'; dom.appendChild(door)
      return { dom, ignoreMutation: () => true }
    }
  },
  addCommands() {
    /* Insert AFTER a currently selected block (otherwise the new portal would replace it) and leave an empty paragraph behind it for the caret. */
    return { insertWebsitePortal: attrs => ({ state, commands }) => commands.insertContentAt(state.selection.node ? state.selection.to : state.selection.from, [{ type: 'websitePortal', attrs }, { type: 'paragraph' }]) }
  }
})

function createExtensions(opts = {}) {
  return [
    DiaryImage,
    WebsitePortal,
    StarterKit.configure({
      heading: { levels: [1, 2, 3] },
      blockquote: false, code: false, codeBlock: false, horizontalRule: false, link: false,
      trailingNode: false, dropcursor: false, gapcursor: false
    }),
    TextStyle, FontFamily, FontSize, Color,
    Highlight.configure({ multicolor: true }),
    TextAlign.configure({ types: ['heading', 'paragraph'], alignments: ['left', 'center', 'right', 'justify'] }),
    SubscriptExclusive, SuperscriptExclusive, Indent,
    Placeholder.configure({ placeholder: opts.placeholder || 'Write here\u2026' })
  ]
}

window.DiaryTiptap = { Editor, createExtensions, INDENT_MAX, version: '3.35.0' }

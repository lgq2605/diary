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
    return ({ node }) => {
      const a = node.attrs, dom = document.createElement('figure'), img = document.createElement('img')
      dom.className = 'ed-fig'; dom.setAttribute('data-align', a.align); dom.style.setProperty('--fw', a.width + '%'); dom.style.setProperty('--ar', a.nw + '/' + a.nh)
      img.alt = a.caption || 'Photo'; img.draggable = false; dom.appendChild(img)
      if (a.caption) { const c = document.createElement('figcaption'); c.textContent = a.caption; dom.appendChild(c) }
      const S = window.DiaryStore
      if (S && a.assetId) S.assetURL(a.assetId).then(u => { if (u) img.src = u; else dom.classList.add('ed-fig-missing') })
      else dom.classList.add('ed-fig-missing')
      return { dom }
    }
  },
  addCommands() {
    /* Insert AFTER a currently selected photo (otherwise the new photo would replace it), and leave an empty paragraph behind it for the caret. */
    return { insertDiaryImage: attrs => ({ state, commands }) => commands.insertContentAt(state.selection.node ? state.selection.to : state.selection.from, [{ type: 'diaryImage', attrs }, { type: 'paragraph' }]) }
  }
})

function createExtensions(opts = {}) {
  return [
    DiaryImage,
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

/* Diary of — the writing toolbar (UI only). It talks to whichever page editor getEditor() returns and never stores anything itself.
   Controls: font family, font size, text colour, highlight, B/I/U/S, superscript/subscript, alignment, paragraph/headings, bullet/numbered lists,
   indent/outdent, undo/redo, select all, clear formatting. Every control reads its state back from the editor (refresh()), so it always shows
   what the caret or selection really has. On small screens only the essentials are shown; a "more" button opens the rest. */
(() => {
  'use strict';
  const doc = document;
  const IS_MAC = /Mac|iPhone|iPad|iPod/.test(navigator.platform || navigator.userAgent || '');
  const MOD = IS_MAC ? '\u2318' : 'Ctrl+', SHIFT = IS_MAC ? '\u21E7' : 'Shift+';

  /* ---------- data tables ---------- */
  const SERIF = "'Times New Roman', Times, serif";
  const FONTS = [   // key = first family name, lower case; the first entry is the page default and is stored as "no font set"
    { key: 'cormorant garamond', group: 'Serif', name: 'Cormorant Garamond', css: "'Cormorant Garamond', Georgia, " + SERIF },
    { key: 'eb garamond', group: 'Serif', name: 'EB Garamond', css: "'EB Garamond', Georgia, " + SERIF },
    { key: 'georgia', group: 'Serif', name: 'Georgia', css: 'Georgia, ' + SERIF },
    { key: 'dancing script', group: 'Handwriting', name: 'Dancing Script', css: "'Dancing Script', 'Segoe Script', 'Brush Script MT', cursive" },
    { key: 'patrick hand', group: 'Handwriting', name: 'Patrick Hand', css: "'Patrick Hand', 'Segoe Print', 'Comic Sans MS', cursive" },
    { key: 'great vibes', group: 'Handwriting', name: 'Great Vibes', css: "'Great Vibes', 'Snell Roundhand', 'Brush Script MT', cursive" },
    { key: 'nunito', group: 'Sans-serif', name: 'Nunito', css: "'Nunito', 'Helvetica Neue', Arial, sans-serif" },
    { key: 'system-ui', group: 'Sans-serif', name: 'System Sans', css: "system-ui, -apple-system, 'Segoe UI', Roboto, 'Helvetica Neue', Arial, sans-serif" }
  ];
  /* Sizes are stored in em relative to the page's own text size (so they scale with the page on every screen). Labels are nominal points; Normal = 14. */
  const SIZES = [10, 12, 14, 16, 18, 20, 24, 28, 36].map(pt => ({ pt, em: +(pt / 14).toFixed(3) }));
  const INKS = [['#4a2f1c', 'Ink brown'], ['#8e2a43', 'Burgundy'], ['#7a4a2a', 'Chestnut'], ['#9a7b4f', 'Sepia'], ['#5d6b3a', 'Olive'], ['#2f4a6b', 'Blue ink'], ['#6b3f66', 'Plum'], ['#b0506a', 'Rose'], ['#4a4a52', 'Graphite']];
  const MARKERS = [['#f7e7a1', 'Butter'], ['#f6cfb1', 'Peach'], ['#f4c1cb', 'Rose'], ['#cfe5c4', 'Mint'], ['#c3dcec', 'Sky'], ['#dccdea', 'Lavender']];
  const BLOCKS = [{ id: 'p', label: 'Text', full: 'Paragraph' }, { id: 1, label: 'Title', full: 'Title' }, { id: 2, label: 'Heading', full: 'Heading' }, { id: 3, label: 'Subhead', full: 'Subheading' }];

  const svg = p => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + p + '</svg>';
  const ICON = {
    left: svg('<path d="M4 6h16M4 10h10M4 14h16M4 18h10"/>'), center: svg('<path d="M4 6h16M7 10h10M4 14h16M7 18h10"/>'),
    right: svg('<path d="M4 6h16M10 10h10M4 14h16M10 18h10"/>'), justify: svg('<path d="M4 6h16M4 10h16M4 14h16M4 18h16"/>'),
    bullets: svg('<circle cx="5" cy="7" r="1" fill="currentColor"/><circle cx="5" cy="12" r="1" fill="currentColor"/><circle cx="5" cy="17" r="1" fill="currentColor"/><path d="M9.5 7H20M9.5 12H20M9.5 17H20"/>'),
    numbers: svg('<path d="M9.5 7H20M9.5 12H20M9.5 17H20"/><path d="M4 5.6l1.4-.8v4.4M3.8 14.6c.3-1 2.6-1 2.6.3 0 1.1-2.5 1.7-2.6 2.9h2.8" stroke-width="1.3"/>'),
    indent: svg('<path d="M4 6h16M12 10h8M12 14h8M4 18h16M4 9.5l3 2.5-3 2.5"/>'), outdent: svg('<path d="M4 6h16M12 10h8M12 14h8M4 18h16M7 9.5L4 12l3 2.5"/>'),
    undo: svg('<path d="M8.5 7.5l-4 4 4 4"/><path d="M5 11.5h9.5a4.5 4.5 0 0 1 0 9H11"/>'), redo: svg('<path d="M15.5 7.5l4 4-4 4"/><path d="M19 11.5H9.5a4.5 4.5 0 0 0 0 9H13"/>'),
    all: svg('<rect x="4.5" y="4.5" width="15" height="15" rx="1.5" stroke-dasharray="2.2 2.2"/><path d="M9 9h6M12 9v6"/>'),
    site: svg('<rect x="3.5" y="5" width="17" height="14" rx="2"/><path d="M3.5 9h17M6.5 7h.01M9 7h.01" stroke-width="2"/><path d="M12 17l3.2-3.2M13 13.2h2.4v2.4"/>'),
    image: svg('<rect x="4" y="5" width="16" height="14" rx="2"/><circle cx="9" cy="10" r="1.4"/><path d="M5 17l5-5 4 4 2-2 3 3"/>'),
    clear: svg('<path d="M5 6h9M9.5 6v10"/><path d="M14.5 14l5 5M19.5 14l-5 5"/>'),
    trash: svg('<path d="M5 7h14M10 7V5h4v2M7 7l.8 12h8.4L17 7M10 11v5M14 11v5"/>'),
    marker: svg('<path d="M15 4.5l4.5 4.5L10 18.5 5.5 14z"/><path d="M5.5 14L4 19.5l6-1"/>'),
    chev: svg('<path d="M7 10l5 5 5-5"/>'), more: svg('<path d="M6 12h.01M12 12h.01M18 12h.01" stroke-width="2.6"/>')
  };

  const norm = s => (s || '').split(',')[0].replace(/["']/g, '').trim().toLowerCase();
  const h = (tag, cls, html) => { const e = doc.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };

  function create(api) {                       // api: { getEditor(), onMore?() }
    const root = h('div', 'ed-tb'); root.setAttribute('role', 'toolbar'); root.setAttribute('aria-label', 'Writing tools'); root.hidden = true;
    const pop = h('div', 'ed-pop'); pop.hidden = true; pop.setAttribute('role', 'listbox');
    const controls = [];                        // { el, update(ed) }
    let popFor = null;

    /* ----- helpers ----- */
    const ed = () => api.getEditor();
    const run = fn => { const e = ed(); if (!e) return; fn(e.chain().focus()).run(); refresh(); };
    function tip(el, label, key) { el.dataset.tip = key ? label + '  \u00B7  ' + key : label; el.setAttribute('aria-label', label); }
    function button(cls, html, label, key, onClick) {
      const b = h('button', 'ed-b ' + cls, html); b.type = 'button'; tip(b, label, key); b.addEventListener('click', onClick); return b;
    }
    function group(name, opt) { const g = h('div', 'ed-g' + (opt ? ' ed-opt-g' : '')); g.dataset.g = name; root.appendChild(g); return g; }
    function add(g, el, update, opt) { if (opt) el.classList.add('ed-opt'); g.appendChild(el); controls.push({ el, update }); return el; }
    function toggle(g, cls, html, label, key, name, cmd, opt) {
      const b = button(cls, html, label, key, () => run(c => c[cmd]()));
      return add(g, b, e => { const on = e.isActive(name); b.setAttribute('aria-pressed', on); b.classList.toggle('is-on', on); }, opt);
    }

    /* ----- popovers (font, size, block type, colours): one floating panel, anchored under the control that opened it ----- */
    function closePop() { if (popFor) { popFor.setAttribute('aria-expanded', 'false'); popFor = null; } pop.hidden = true; pop.textContent = ''; }
    function openPop(anchor, build, cls) {
      if (popFor === anchor) { closePop(); return; }
      closePop(); popFor = anchor; anchor.setAttribute('aria-expanded', 'true'); pop.className = 'ed-pop ' + (cls || ''); build(pop); pop.hidden = false;
      const r = anchor.getBoundingClientRect(), pw = pop.offsetWidth, ph = pop.offsetHeight;
      pop.style.left = Math.max(8, Math.min(innerWidth - pw - 8, r.left + r.width / 2 - pw / 2)) + 'px';
      pop.style.top = Math.min(r.bottom + 8, Math.max(8, innerHeight - ph - 8)) + 'px';
    }
    function option(label, selected, style, onPick, extra) {
      const o = h('button', 'ed-o' + (selected ? ' is-on' : ''), '<span class="ed-o-l"></span>' + (extra || '')); o.type = 'button'; o.setAttribute('role', 'option'); o.setAttribute('aria-selected', !!selected);
      const l = o.firstChild; l.textContent = label; if (style) l.style.cssText = style;
      o.addEventListener('click', () => { onPick(); closePop(); }); return o;
    }
    function menuButton(g, cls, label, onOpen, opt) {
      const b = button('ed-menu ' + cls, '<span class="ed-mv"></span>' + ICON.chev, label, '', () => openPop(b, onOpen.build, onOpen.cls));
      b.setAttribute('aria-haspopup', 'listbox'); b.setAttribute('aria-expanded', 'false');
      const v = b.firstChild; return { b, v, el: add(g, b, onOpen.update ? e => onOpen.update(e, v, b) : () => {}, opt) };
    }

    /* ===== group: type ===== */
    const gType = group('type', true);
    menuButton(gType, 'ed-font', 'Font', {
      cls: 'ed-pop-font',
      build(p) {
        const e = ed(), cur = norm(e && e.getAttributes('textStyle').fontFamily) || FONTS[0].key; let last = '';
        for (const f of FONTS) {
          if (f.group !== last) { p.appendChild(h('div', 'ed-ph', f.group)); last = f.group; }
          p.appendChild(option(f.name, cur === f.key, 'font-family:' + f.css, () => run(c => (f === FONTS[0] ? c.unsetFontFamily() : c.setFontFamily(f.css)))));
        }
      },
      update(e, v) { const k = norm(e.getAttributes('textStyle').fontFamily) || FONTS[0].key; const f = FONTS.find(x => x.key === k); v.textContent = f ? f.name : k; v.style.fontFamily = f ? f.css : ''; }
    }, true);
    menuButton(gType, 'ed-size', 'Font size', {
      cls: 'ed-pop-size',
      build(p) {
        const e = ed(), cur = parseFloat(e && e.getAttributes('textStyle').fontSize) || 1;
        for (const s of SIZES) p.appendChild(option(String(s.pt), Math.abs(cur - s.em) < .02, '', () => run(c => (s.em === 1 ? c.unsetFontSize() : c.setFontSize(s.em + 'em')))));
      },
      update(e, v) { const cur = parseFloat(e.getAttributes('textStyle').fontSize) || 1; const s = SIZES.reduce((a, b) => (Math.abs(b.em - cur) < Math.abs(a.em - cur) ? b : a)); v.textContent = s.pt; }
    }, true);

    /* ===== group: character formatting ===== */
    const gMarks = group('marks');
    toggle(gMarks, 'ed-ch ed-bold', '<b>B</b>', 'Bold', MOD + 'B', 'bold', 'toggleBold');
    toggle(gMarks, 'ed-ch ed-ital', '<i>I</i>', 'Italic', MOD + 'I', 'italic', 'toggleItalic');
    toggle(gMarks, 'ed-ch ed-und', '<u>U</u>', 'Underline', MOD + 'U', 'underline', 'toggleUnderline');
    toggle(gMarks, 'ed-ch ed-strk', '<s>S</s>', 'Strikethrough', MOD + SHIFT + 'X', 'strike', 'toggleStrike', true);
    toggle(gMarks, 'ed-ch', 'x<sup>2</sup>', 'Superscript', MOD + '.', 'superscript', 'toggleSuperscript', true);
    toggle(gMarks, 'ed-ch', 'x<sub>2</sub>', 'Subscript', MOD + ',', 'subscript', 'toggleSubscript', true);

    /* ===== group: colours ===== */
    const gColor = group('color', true);
    function swatches(p, list, cur, pick, clearLabel, customApply) {
      const grid = h('div', 'ed-sw');
      for (const [hex, name] of list) {
        const s = h('button', 'ed-s' + (cur && cur.toLowerCase() === hex ? ' is-on' : '')); s.type = 'button'; s.style.background = hex; s.dataset.tip = name; s.setAttribute('aria-label', name);
        s.addEventListener('click', () => { pick(hex); closePop(); }); grid.appendChild(s);
      }
      p.appendChild(grid);
      const row = h('div', 'ed-sr'); const clr = h('button', 'ed-sl', clearLabel); clr.type = 'button'; clr.addEventListener('click', () => { pick(null); closePop(); }); row.appendChild(clr);
      const cust = h('label', 'ed-sl ed-custom', 'Custom\u2026'); const inp = h('input'); inp.type = 'color'; inp.value = cur && /^#[0-9a-f]{6}$/i.test(cur) ? cur : '#8e2a43';
      inp.addEventListener('input', () => customApply(inp.value)); inp.addEventListener('change', () => closePop()); cust.appendChild(inp); row.appendChild(cust); p.appendChild(row);
    }
    menuButton(gColor, 'ed-ico ed-tcolor', 'Text colour', {
      cls: 'ed-pop-sw',
      build(p) { const e = ed(); swatches(p, INKS, e && e.getAttributes('textStyle').color, hx => run(c => (hx ? c.setColor(hx) : c.unsetColor())), 'Default ink', hx => run(c => c.setColor(hx))); },
      update(e, v, b) { v.innerHTML = '<span class="ed-gA">A</span><i class="ed-bar"></i>'; v.querySelector('.ed-bar').style.background = e.getAttributes('textStyle').color || INKS[0][0]; }
    }, true);
    menuButton(gColor, 'ed-ico ed-hl', 'Highlight colour', {
      cls: 'ed-pop-sw',
      build(p) { const e = ed(); swatches(p, MARKERS, e && e.getAttributes('highlight').color, hx => run(c => (hx ? c.setHighlight({ color: hx }) : c.unsetHighlight())), 'No highlight', hx => run(c => c.setHighlight({ color: hx }))); },
      update(e, v, b) { v.innerHTML = ICON.marker + '<i class="ed-bar"></i>'; v.querySelector('.ed-bar').style.background = e.getAttributes('highlight').color || 'transparent'; b.classList.toggle('is-on', e.isActive('highlight')); }
    }, true);

    /* ===== group: paragraph ===== */
    const gPara = group('para', true);
    menuButton(gPara, 'ed-block', 'Paragraph style', {
      cls: 'ed-pop-block',
      build(p) {
        const e = ed();
        for (const b of BLOCKS) {
          const on = e && (b.id === 'p' ? e.isActive('paragraph') : e.isActive('heading', { level: b.id }));
          p.appendChild(option(b.full, on, b.id === 'p' ? '' : 'font-weight:700;font-size:' + (b.id === 1 ? 1.35 : b.id === 2 ? 1.18 : 1.05) + 'em', () => run(c => (b.id === 'p' ? c.setParagraph() : c.setHeading({ level: b.id })))));
        }
      },
      update(e, v) { const b = BLOCKS.find(x => (x.id === 'p' ? e.isActive('paragraph') : e.isActive('heading', { level: x.id }))); v.textContent = b ? b.label : 'Text'; }
    }, true);
    for (const [a, label, key] of [['left', 'Align left', 'L'], ['center', 'Align centre', 'E'], ['right', 'Align right', 'R'], ['justify', 'Justify', 'J']]) {
      const b = button('ed-ico', ICON[a], label, MOD + SHIFT + key, () => run(c => c.setTextAlign(a)));
      add(gPara, b, e => { const cur = e.state.selection.$from.parent.attrs.textAlign || 'left'; b.setAttribute('aria-pressed', cur === a); b.classList.toggle('is-on', cur === a); }, true);
    }
    toggle(gPara, 'ed-ico', ICON.bullets, 'Bulleted list', MOD + SHIFT + '8', 'bulletList', 'toggleBulletList', true);
    toggle(gPara, 'ed-ico', ICON.numbers, 'Numbered list', MOD + SHIFT + '7', 'orderedList', 'toggleOrderedList', true);
    add(gPara, button('ed-ico', ICON.outdent, 'Decrease indent', MOD + '[', () => run(c => c.outdent())), () => {}, true);
    add(gPara, button('ed-ico', ICON.indent, 'Increase indent', MOD + ']', () => run(c => c.indent())), () => {}, true);

    /* ===== group: editing ===== */
    const gEdit = group('edit');
    const undo = button('ed-ico', ICON.undo, 'Undo', MOD + 'Z', () => run(c => c.undo())); add(gEdit, undo, e => { undo.disabled = !e.can().undo(); });
    const redo = button('ed-ico', ICON.redo, 'Redo', MOD + (IS_MAC ? SHIFT + 'Z' : 'Y'), () => run(c => c.redo())); add(gEdit, redo, e => { redo.disabled = !e.can().redo(); });
    add(gEdit, button('ed-ico', ICON.all, 'Select all', MOD + 'A', () => run(c => c.selectAll())), () => {}, true);
    add(gEdit, button('ed-ico', ICON.image, 'Insert photo', '', () => { if (window.DiaryImages) DiaryImages.pick(ed()); }), () => {});
    /* Websites (owner only): put one of this diary's websites on the page, delete one for good, or upload a new one (a ZIP, a folder or a single .html file: everything else is worked out by itself) */
    const site = button('ed-ico ed-menu', ICON.site, 'Websites', '', () => openPop(site, p => {
      const P = window.DiaryPortal; if (!P) return;
      const all = P.list();
      if (all.length) p.appendChild(h('div', 'ed-ph', 'Put on this page'));
      for (const s of all) {
        const row = h('div', 'ed-orow'), del = h('button', 'ed-odel', ICON.trash); del.type = 'button'; del.title = 'Delete \u201c' + s.title + '\u201d from the diary'; del.setAttribute('aria-label', 'Delete website ' + s.title);
        row.append(option(s.title, false, '', () => P.insert(ed(), s.id)), del);
        del.addEventListener('click', async e => {
          e.stopPropagation(); closePop();
          const yes = window.DiaryDialog ? await DiaryDialog.confirm({ title: 'Delete \u201c' + s.title + '\u201d?', body: 'The website, its preview and every copy of it on the pages will be removed for good from this device and from the cloud.', ok: 'Delete website', cancel: 'Cancel' }) : false;
          if (yes) P.removeSite(s.id);
        });
        p.appendChild(row);
      }
      p.appendChild(h('div', 'ed-ph', 'Upload a website'));
      p.appendChild(option('A ZIP file\u2026', false, '', () => P.upload('zip', ed())));
      p.appendChild(option('A folder\u2026', false, '', () => P.upload('folder', ed())));
      p.appendChild(option('A single .html file\u2026', false, '', () => P.upload('html', ed())));
    }));
    site.setAttribute('aria-haspopup', 'listbox'); site.setAttribute('aria-expanded', 'false');
    add(gEdit, site, () => { site.hidden = !(window.DiaryPortal && window.DiaryDocs && DiaryDocs.canEdit()); });
    add(gEdit, button('ed-ico', ICON.clear, 'Clear formatting', '', () => run(c => c.unsetAllMarks())), () => {}, true);

    /* "more" button (small screens only: CSS hides it otherwise) */
    const more = button('ed-ico ed-more', ICON.more, 'More tools', '', () => { root.classList.toggle('open'); closePop(); more.setAttribute('aria-expanded', root.classList.contains('open')); });
    more.setAttribute('aria-expanded', 'false'); root.appendChild(more);

    /* ----- state refresh ----- */
    function refresh() {
      const e = ed(); root.classList.toggle('is-idle', !e);
      if (!e || !root.isConnected) return;
      for (const c of controls) { try { c.update(e); } catch (err) { /* a control must never break the others */ } }
    }

    /* ----- keep the editor's selection while clicking tools; close popovers on outside click ----- */
    for (const el of [root, pop]) el.addEventListener('mousedown', ev => { if (!ev.target.closest('input')) ev.preventDefault(); });
    doc.addEventListener('mousedown', ev => { if (popFor && !pop.contains(ev.target) && !popFor.contains(ev.target)) closePop(); }, true);
    pop.addEventListener('keydown', ev => {
      const items = [...pop.querySelectorAll('.ed-o,.ed-s,.ed-sl')], i = items.indexOf(doc.activeElement);
      if (ev.key === 'ArrowDown' || ev.key === 'ArrowRight') { ev.preventDefault(); (items[i + 1] || items[0]).focus(); }
      else if (ev.key === 'ArrowUp' || ev.key === 'ArrowLeft') { ev.preventDefault(); (items[i - 1] || items[items.length - 1]).focus(); }
      else if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); const a = popFor; closePop(); a && a.focus(); }
    });
    root.addEventListener('keydown', ev => {   // Enter/Space on a menu button opens it and moves focus into the list for keyboard users
      if ((ev.key === 'ArrowDown') && ev.target.classList && ev.target.classList.contains('ed-menu')) { ev.preventDefault(); ev.target.click(); const f = pop.querySelector('.is-on') || pop.querySelector('.ed-o,.ed-s'); f && f.focus(); }
    });
    addEventListener('resize', closePop);

    doc.body.append(root, pop);
    return {
      el: root, refresh, closePop,
      get popOpen() { return !!popFor; },
      show() { root.hidden = false; requestAnimationFrame(() => root.classList.add('on')); refresh(); },
      hide() { closePop(); root.classList.remove('on', 'open'); root.hidden = true; }
    };
  }
  window.DiaryToolbar = { create, FONTS, SIZES, INKS, MARKERS };
})();
